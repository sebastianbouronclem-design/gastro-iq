"""Gastro IQ · deja solo el plato de una reconstrucción por fotogrametría (COLMAP).

La fotogrametría reconstruye el plato *y la mesa*. Se analiza la escena una vez:
  1. plano de la mesa (RANSAC) con su ruido real, y qué lado es «arriba» (donde están las cámaras),
  2. centro del plato (el punto al que miran las cámaras) y su borde (perfil de alturas),
y con ese análisis se trabaja en tres momentos del proceso:
  --modo puntos  nube densa de COLMAP → solo el plato y un anillo de mesa (la superficie sale con
                 todo su detalle en el plato) y guarda el análisis en JSON;
  --modo malla   superficie → quita la mesa y los restos (en las coordenadas de COLMAP, para
                 texturizar después solo el plato a la resolución de las fotos);
  --modo final   malla texturizada → +Y arriba, base en y = 0, centrada → GLB.
Sin --modo se hace todo de una vez sobre una malla (uso antiguo).
La escala la ajusta después el servidor con el tamaño real del plato.

Uso: python limpiar_escena.py --entrada X --salida Y [--camaras images.txt] [--modo M --analisis a.json]
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
import trimesh
from perfil import contorno, lateral
from calidad_3d import proteger_atlas, suavizar
from reparar_plato import parches, radio_sin_mesa


def log(msg):
    print(f"[limpieza] {msg}", flush=True)


def plano_mesa(v, umbral, iteraciones=400, seed=7):
    """Plano con más vértices cerca (la mesa suele ser la superficie más grande de la escena)."""
    rng = np.random.default_rng(seed)
    mejor = (0, None, None)
    muestra = v if len(v) <= 60000 else v[rng.choice(len(v), 60000, replace=False)]
    for _ in range(iteraciones):
        a, b, c = muestra[rng.choice(len(muestra), 3, replace=False)]
        n = np.cross(b - a, c - a)
        norma = np.linalg.norm(n)
        if norma < 1e-12:
            continue
        n /= norma
        d = -n @ a
        dentro = int((np.abs(muestra @ n + d) < umbral).sum())
        if dentro > mejor[0]:
            mejor = (dentro, n, d)
    _, n, d = mejor
    # Ajuste fino por mínimos cuadrados con los puntos del plano
    pts = v[np.abs(v @ n + d) < umbral]
    centro = pts.mean(0)
    _, _, vt = np.linalg.svd(pts - centro, full_matrices=False)
    n = vt[2] / np.linalg.norm(vt[2])
    return n, -n @ centro, len(pts) / len(v)


def camaras_xmp(carpeta):
    """Cámaras de RealityScan (XMP junto a cada foto): posición y matriz de rotación (mundo → cámara).
    Devuelve filas [centro, eje de vista]. El sentido del eje no importa para «punto_mirado»."""
    import re
    filas = []
    for f in sorted(Path(carpeta).glob("*.xmp")):
        t = f.read_text(encoding="utf-8", errors="replace")
        pos = re.search(r"<xcr:Position>([^<]+)</xcr:Position>", t) or re.search(r'xcr:Position="([^"]+)"', t)
        rot = re.search(r"<xcr:Rotation>([^<]+)</xcr:Rotation>", t) or re.search(r'xcr:Rotation="([^"]+)"', t)
        if not pos or not rot:
            continue
        C = np.array(pos.group(1).split(), dtype=float)
        R = np.array(rot.group(1).split(), dtype=float).reshape(3, 3)
        if C.shape == (3,):
            filas.append(np.r_[C, R[2]])
    return np.array(filas).reshape(-1, 6)


def colores_desde_fotos(V, carpeta, max_camaras=14, lado=900):
    """Color de cada vértice sacado de las fotos con las cámaras de RealityScan (XMP): se proyecta en
    varias fotos y se toma la mediana (así un tapado puntual en una foto no cuenta)."""
    import re
    from PIL import Image
    pares = []
    for f in sorted(Path(carpeta).glob("*.xmp")):
        img = next((f.with_suffix(e) for e in (".png", ".jpg", ".jpeg") if f.with_suffix(e).exists()), None)
        if img:
            pares.append((f, img))
    if not pares:
        return None
    pares = pares[:: max(1, len(pares) // max_camaras)][:max_camaras]
    muestras = []
    for xmp, img in pares:
        t = xmp.read_text(encoding="utf-8", errors="replace")
        pos = re.search(r"<xcr:Position>([^<]+)<", t)
        rot = re.search(r"<xcr:Rotation>([^<]+)<", t)
        f35 = re.search(r'FocalLength35mm="([^"]+)"', t)
        if not (pos and rot and f35):
            continue
        C = np.array(pos.group(1).split(), dtype=float)
        R = np.array(rot.group(1).split(), dtype=float).reshape(3, 3)
        im = Image.open(img).convert("RGB")
        W, H = im.size
        k = min(1.0, lado / max(W, H))
        im = np.asarray(im.resize((max(1, int(W * k)), max(1, int(H * k)))))
        h, w = im.shape[:2]
        fp = float(f35.group(1)) / 36.0 * max(w, h)
        X = (V - C) @ R.T
        z = X[:, 2]
        ok = z > 1e-9
        u = np.full(len(V), -1.0)
        v = np.full(len(V), -1.0)
        u[ok] = w / 2 + fp * X[ok, 0] / z[ok]
        v[ok] = h / 2 + fp * X[ok, 1] / z[ok]
        ok &= (u >= 0) & (u < w) & (v >= 0) & (v < h)
        c = np.full((len(V), 3), np.nan)
        c[ok] = im[v[ok].astype(int), u[ok].astype(int)]
        muestras.append(c)
    if len(muestras) < 3:
        return None
    col = np.nanmedian(np.stack(muestras), axis=0)
    if np.isnan(col).all():
        return None
    return np.where(np.isnan(col), np.nanmedian(col, axis=0), col)


def centros_camaras(ruta):
    """Cámaras: images.txt de COLMAP (C = -Rᵀ·t, cuaternión qw qx qy qz) o carpeta con XMP de RealityScan."""
    if Path(ruta).is_dir():
        return camaras_xmp(ruta)
    centros = []
    with open(ruta, encoding="utf-8") as f:
        lineas = [l.rstrip("\n") for l in f if not l.startswith("#")]
    for l in lineas[::2]:  # cada imagen ocupa dos líneas (la 2.ª, con sus puntos, puede estar vacía)
        p = l.split()
        if len(p) < 8:
            continue
        qw, qx, qy, qz, tx, ty, tz = map(float, p[1:8])
        R = trimesh.transformations.quaternion_matrix([qw, qx, qy, qz])[:3, :3]
        centros.append(np.r_[-R.T @ np.array([tx, ty, tz]), R.T @ np.array([0.0, 0.0, 1.0])])
    return np.array(centros).reshape(-1, 6)


def punto_mirado(cams):
    """Punto más cercano a todos los ejes de vista (las cámaras giran alrededor del plato)."""
    A = np.zeros((3, 3))
    b = np.zeros(3)
    for c, d in zip(cams[:, :3], cams[:, 3:]):
        d = d / np.linalg.norm(d)
        P = np.eye(3) - np.outer(d, d)
        A += P
        b += P @ c
    return np.linalg.lstsq(A, b, rcond=None)[0]


def leer_ply_texturizado(ruta):
    """PLY de texto de COLMAP mesh_texturer: vértices compartidos, 6 coordenadas de textura por cara
    y «comment TextureFile». Devuelve (malla unida, uv por cara (F,3,2), ruta de la textura) o None."""
    with open(ruta, "rb") as f:
        cabecera = []
        while True:
            linea = f.readline().decode("ascii", "replace").strip()
            cabecera.append(linea)
            if linea == "end_header" or not linea:
                break
        if "format ascii 1.0" not in cabecera or not any("texcoord" in l for l in cabecera):
            return None
        textura = next((l.split(" ", 2)[2] for l in cabecera if l.startswith("comment TextureFile")), None)
        nv = int(next(l.split()[2] for l in cabecera if l.startswith("element vertex")))
        nf = int(next(l.split()[2] for l in cabecera if l.startswith("element face")))
        resto = f.read().decode("ascii").split("\n")
    vert = np.array(" ".join(resto[:nv]).split(), dtype=np.float64).reshape(nv, -1)[:, :3]
    filas = np.array(" ".join(resto[nv:nv + nf]).split(), dtype=np.float64).reshape(nf, 11)
    caras = filas[:, 1:4].astype(np.int64)
    uv = filas[:, 5:11].reshape(nf, 3, 2)
    if textura:
        textura = str(Path(ruta).parent / textura)
    return trimesh.Trimesh(vert, caras, process=False), uv, textura


def unir_texturas(escena):
    """RealityScan puede repartir la textura en varias páginas (una malla por página). Se juntan en
    un solo atlas en cuadrícula y se ajustan las coordenadas de textura de cada parte."""
    from PIL import Image
    partes = [g for g in escena.geometry.values() if isinstance(g, trimesh.Trimesh) and len(g.faces)]
    con_tex = [g for g in partes if isinstance(g.visual, trimesh.visual.TextureVisuals) and g.visual.uv is not None
               and getattr(g.visual.material, "image", None) is not None]
    if len(con_tex) <= 1:
        return None
    n = int(np.ceil(np.sqrt(len(con_tex))))
    lado = min(8192, max(img.size[0] for img in (g.visual.material.image for g in con_tex)) * n)
    celda = lado // n
    atlas = Image.new("RGB", (celda * n, celda * n))
    vs, fs, uvs, base = [], [], [], 0
    for k, g in enumerate(con_tex):
        fila, col = divmod(k, n)
        atlas.paste(g.visual.material.image.convert("RGB").resize((celda, celda)), (col * celda, fila * celda))
        uv = np.asarray(g.visual.uv, dtype=float)
        u = (col + np.clip(uv[:, 0], 0, 1)) / n
        v = (n - 1 - fila + np.clip(uv[:, 1], 0, 1)) / n  # v hacia arriba (convención glTF/trimesh)
        vs.append(g.vertices)
        fs.append(g.faces + base)
        uvs.append(np.c_[u, v])
        base += len(g.vertices)
    log(f"{len(con_tex)} páginas de textura unidas en un atlas de {atlas.size[0]} px")
    material = trimesh.visual.material.SimpleMaterial(image=atlas)
    return trimesh.Trimesh(np.vstack(vs), np.vstack(fs), visual=trimesh.visual.TextureVisuals(uv=np.vstack(uvs), material=material), process=False)


def cargar(entrada):
    if entrada.lower().endswith(".ply"):
        r = leer_ply_texturizado(entrada)
        if r:
            return r
    cargado = trimesh.load(entrada, process=False)
    mesh = (unir_texturas(cargado) if isinstance(cargado, trimesh.Scene) else None) or trimesh.load(entrada, force="mesh", process=False)
    uv = None
    if isinstance(mesh, trimesh.Trimesh) and isinstance(mesh.visual, trimesh.visual.TextureVisuals) and mesh.visual.uv is not None:
        # Las caras unidas conservan su uv por cara; la topología se rehace uniendo vértices por posición.
        uv = mesh.visual.uv[mesh.faces]
        img = mesh.visual.material.image if hasattr(mesh.visual.material, "image") else None
        unida = trimesh.Trimesh(mesh.vertices, mesh.faces, process=False)
        unida.merge_vertices(merge_tex=True, merge_norm=True)
        return unida, uv, img
    return mesh, None, None


def vajilla_hibrida(mesh, uv, img):
    """Conserva la textura de la cara superior. La cara inferior no toma color del mantel."""
    from reparar_plato import detectar_vajilla, casco_vajilla, alisar_esmalte
    from calidad_3d import ceramica
    if uv is None or img is None or not np.isfinite(uv).all() or uv.min() < -1e-5 or uv.max() > 1.00001:
        return None
    result=detectar_vajilla(np.asarray(mesh.vertices))
    if result is None:
        return None
    ajuste, r, alto, suelo=result
    nivel=suelo
    h=alto-nivel
    y=mesh.vertices[:,1]
    # El umbral sube hacia el labio, donde suele quedar tejido capturado bajo la vajilla.
    limite=nivel+h*np.interp(r,[0,.68,.84,.94,1],[.095,.095,.24,.55,.78])
    # Evitar triángulos colgantes por debajo del perfil del soporte.
    interior=nivel+h*np.interp(r,[0,.54,.57,.71,.88,.975,.99],[.09,.09,.17,.31,.63,.86,.93])
    limite=np.maximum(limite,interior)
    mascara=((r<=.987)&(y>=limite))[mesh.faces].all(axis=1)
    if mascara.sum()<500 or mascara.mean()<.23:
        return None
    tone=ceramica(img,uv[mascara],r[mesh.faces[mascara]])
    if tone is None:
        return None
    v=np.asarray(mesh.vertices)-[ajuste[0],nivel,ajuste[1]]
    f=mesh.faces[mascara]
    alisar_esmalte(v,f,r,h,uv[mascara],img,tone)
    arriba=trimesh.Trimesh(v,f,process=False)
    arriba.remove_unreferenced_vertices()
    # Ajustar una banda de apoyo por debajo del alimento, sin tallar la superficie real.
    q=arriba.vertices
    base,caras=casco_vajilla(ajuste,h,visto=np.vstack([q,q[arriba.faces].mean(1)]))
    log(f"vajilla ajustada · {mascara.sum()} caras originales y {len(caras)} de soporte")
    return arriba,uv[mascara],base,caras,tone


def equilibrar(img, blanco):
    """Corrige el color de la luz y la exposición con el papel del tapete como referencia. A medias:
    un plato bajo luz cálida debe seguir viéndose apetecible, pero no naranja ni oscuro."""
    if not blanco or img is None:
        return img
    b = np.clip(np.asarray(blanco, float), 40, 255)
    color = np.clip((b.mean() / b) ** .7, .82, 1.2)
    luz = float(np.clip((232 / b.mean()) ** .8, .92, 1.3))
    x = np.arange(256) / 255
    tablas = []
    for c in color:
        y = np.clip(x * c * luz, 0, None)
        y = np.where(y > .85, .85 + .15 * np.tanh((y - .85) / .15), y)  # sin quemar los blancos
        tablas.append(np.rint(255 * np.clip(y, 0, 1)).astype(np.uint8))
    log(f"color ajustado con el papel del tapete (luz x{luz:.2f})")
    return img.convert("RGB").point(np.concatenate(tablas).tolist())


def exportar(mesh, uv, textura, salida, botella=False, reparar=False, soporte=None):
    """`soporte`: (vértices, caras, tono) de la parte de la vajilla que ninguna cámara vio."""
    if uv is None:
        mesh.export(salida)
        return
    # Se desdobla cada cara para llevar su propia coordenada de textura.
    from PIL import Image
    img = Image.open(textura).convert("RGB") if isinstance(textura, str) else textura
    medido = soporte is not None
    if medido:
        base,caras,tone=soporte
    else:
        soporte=vajilla_hibrida(mesh,uv,img.convert('RGB')) if reparar and not botella and img is not None else None
        if soporte is not None:
            mesh,uv,base,caras,tone=soporte
    img = proteger_atlas(img, uv)
    from botella import acabado, detalle_textura
    img = detalle_textura(img)
    mapa = acabado(img, botella)
    normales = None
    if botella:
        from botella import normales_botella
        normales = normales_botella(np.asarray(mesh.vertices), np.asarray(mesh.faces))
    else:
        from calidad_3d import normales_suaves
        normales=normales_suaves(np.asarray(mesh.vertices),np.asarray(mesh.faces))
    v = mesh.vertices[mesh.faces].reshape(-1, 3)
    if soporte is not None:
        # Franja independiente para el esmalte, sin solapamiento con las islas UV originales.
        w,h=img.size
        extra=max(32,h//24)
        atlas=Image.new("RGB",(w,h+extra),tuple(map(int,tone)))
        atlas.paste(img,(0,0))
        atlas.paste(img.crop((0,h-1,w,h)).resize((w,extra//4)),(0,h))
        img=atlas
        uv=uv.copy()
        uv[...,1]=(uv[...,1]*h+extra)/(h+extra)
        extra_uv=np.full((len(caras),3,2),.5)
        extra_uv[...,1]=.35*extra/(h+extra)
        uv=np.concatenate([uv,extra_uv])
        # Mapa de datos lineal con acabado satinado en el soporte.
        mw,mh=mapa.size
        banda=max(2,round(mh*extra/h))
        rough=Image.new("RGB",(mw,mh+banda),(122,122,122))
        rough.paste(mapa,(0,0))
        mapa=rough
        normales=np.vstack([normales,normales_suaves(base,caras)])
        v=np.vstack([v,base[caras].reshape(-1,3)])
        if not medido:
            v-=np.array([(v[:,0].max()+v[:,0].min())/2,v[:,1].min(),(v[:,2].max()+v[:,2].min())/2])
    f = np.arange(len(v)).reshape(-1, 3)
    material = trimesh.visual.material.PBRMaterial(baseColorTexture=img, metallicFactor=0.0, roughnessFactor=1.0, metallicRoughnessTexture=mapa)
    visual = trimesh.visual.TextureVisuals(uv=uv.reshape(-1, 2), material=material)
    trimesh.Trimesh(v, f, visual=visual, vertex_normals=normales, process=False).export(salida)


def quedarse(mesh, uv, mascara):
    mesh.update_faces(mascara)
    mesh.remove_unreferenced_vertices()
    return mesh, (uv[mascara] if uv is not None else None)


def borde_del_plato(pts, centro, umbral, diag, es_plato=None):
    """Recorre anillos desde el centro. Sin color: el plato sobresale y el borde es donde la altura
    mediana vuelve a la mesa. Con color (es_plato: sobresale o no tiene el color de la mesa): el
    borde es donde la mayoría del anillo vuelve a ser mesa. Dos anillos seguidos para confirmarlo."""
    r = np.linalg.norm(pts[:, [0, 2]] - centro, axis=1)
    y = pts[:, 1]
    paso = diag * 0.004
    visto, bajos = False, 0
    for k in range(1, int(0.5 * diag / paso)):
        sel = (r >= (k - 1) * paso) & (r < k * paso)
        if sel.sum() < 20:
            continue
        if es_plato is not None:
            frac = float(es_plato[sel].mean())
            dentro, fuera = frac > 0.6, frac < 0.35
        else:
            med = float(np.median(y[sel]))
            dentro, fuera = med > 3 * umbral, med < 1.5 * umbral
        if dentro:
            visto, bajos = True, 0
        elif visto and fuera:
            bajos += 1
            if bajos >= 2:
                return (k - 2) * paso * 1.05
    return None


def color_de_plato(p, colores, umbral, centro, radio_comida):
    """Un plato llano queda casi a ras de mesa: se separa por color. Agrupa en 3 colores lo que está a
    la altura de la mesa cerca de la comida; el grupo más cercano al centro es el plato si está
    claramente más dentro que el resto. Devuelve (centros de color, índice del grupo plato) o None."""
    r = np.linalg.norm(p[:, [0, 2]] - centro, axis=1)
    sel = (np.abs(p[:, 1]) < 2 * umbral) & (r < 3 * radio_comida)
    if sel.sum() < 1000:
        return None
    c = colores[sel].astype(float)
    rr = r[sel]
    rng = np.random.default_rng(3)
    cent = c[rng.choice(len(c), 3, replace=False)]
    for _ in range(25):
        g = np.argmin(((c[:, None, :] - cent[None]) ** 2).sum(-1), axis=1)
        cent = np.array([c[g == k].mean(axis=0) if (g == k).any() else cent[k] for k in range(3)])
    radio_medio = np.array([rr[g == k].mean() if (g == k).sum() > 50 else np.inf for k in range(3)])
    k = int(np.argmin(radio_medio))
    otros = np.delete(radio_medio, k)
    otros = otros[np.isfinite(otros)]
    if not len(otros) or radio_medio[k] > 0.75 * otros.min() or np.linalg.norm(cent[k] - np.delete(cent, k, 0), axis=1).min() < 30:
        return None
    return cent, k


def leer_ply(ruta):
    """PLY binario (little endian) de COLMAP: devuelve (cabecera de vértice, vértices estructurados,
    caras (F,3) o None)."""
    tipos = {"float": "<f4", "float32": "<f4", "double": "<f8", "float64": "<f8", "uchar": "u1",
             "uint8": "u1", "int": "<i4", "int32": "<i4", "uint": "<u4", "uint32": "<u4"}
    with open(ruta, "rb") as f:
        props, elem, nv, nf, binario = [], None, 0, 0, False
        lista = ("u1", "<i4")
        while True:
            linea = f.readline().decode("ascii", "replace").strip()
            if linea == "end_header" or not linea:
                break
            p = linea.split()
            if p[0] == "format":
                binario = p[1] == "binary_little_endian"
            elif p[0] == "element":
                elem = p[1]
                if elem == "vertex":
                    nv = int(p[2])
                elif elem == "face":
                    nf = int(p[2])
            elif p[0] == "property" and elem == "vertex":
                props.append((p[2], tipos[p[1]]))
            elif p[0] == "property" and elem == "face" and p[1] == "list":
                lista = (tipos[p[2]], tipos[p[3]])
        if not binario:
            raise RuntimeError(f"{Path(ruta).name}: se esperaba un PLY binario")
        dt = np.dtype(props)
        vert = np.frombuffer(f.read(nv * dt.itemsize), dtype=dt, count=nv)
        caras = None
        if nf:
            dt_cara = np.dtype([("n", lista[0]), ("i", lista[1], 3)])
            rec = np.frombuffer(f.read(nf * dt_cara.itemsize), dtype=dt_cara, count=nf)
            if not (rec["n"] == 3).all():
                raise RuntimeError("La malla tiene caras que no son triángulos")
            caras = rec["i"].astype(np.int64)
    return props, vert, caras


def escribir_ply_puntos(ruta, props, vert):
    nombres = {"<f4": "float", "<f8": "double", "u1": "uchar", "<i4": "int", "<u4": "uint"}
    cab = ["ply", "format binary_little_endian 1.0", f"element vertex {len(vert)}"]
    cab += [f"property {nombres[t]} {n}" for n, t in props] + ["end_header", ""]
    with open(ruta, "wb") as f:
        f.write("\n".join(cab).encode("ascii"))
        f.write(np.ascontiguousarray(vert).tobytes())


def escribir_ply_malla(ruta, v, caras):
    cab = ["ply", "format binary_little_endian 1.0", f"element vertex {len(v)}",
           "property float x", "property float y", "property float z",
           f"element face {len(caras)}", "property list uchar int vertex_index", "end_header", ""]
    rec = np.empty(len(caras), dtype=np.dtype([("n", "u1"), ("i", "<i4", 3)]))
    rec["n"] = 3
    rec["i"] = caras
    with open(ruta, "wb") as f:
        f.write("\n".join(cab).encode("ascii"))
        f.write(np.asarray(v, dtype="<f4").tobytes())
        f.write(rec.tobytes())


def analizar(pts, camaras=None, colores=None, botella=None):
    """Analiza la escena con puntos repartidos por ella. Devuelve la transformación M (escena →
    marco del plato: mesa en y = 0, +Y arriba, plato centrado en x = z = 0), el margen de la mesa,
    el radio del plato y el tamaño de la escena."""
    lo, hi = np.percentile(pts, [1, 99], axis=0)  # sin puntos sueltos lejanos
    diag = float(np.linalg.norm(hi - lo))
    umbral = diag * 0.006
    n, d, frac = plano_mesa(pts, umbral)
    # El umbral inicial depende del tamaño de toda la escena y puede superar la altura del plato
    # (unos 2 cm). Se ajusta al grosor real de la mesa: el ruido de los puntos que caen en ella.
    cerca = np.abs(pts @ n + d)
    cerca = cerca[cerca < umbral]
    if len(cerca) > 100:
        ruido = 1.4826 * float(np.median(cerca))
        umbral = max(min(umbral, 4 * ruido), diag * 0.0008)
    log(f"mesa encontrada ({frac:.0%} de la escena), margen {umbral / diag:.4f} de la escena")

    # «Arriba» es el lado de la mesa donde están las cámaras (si se conocen); si no, el lado
    # con más puntos que sobresalen (el plato sobresale de la mesa).
    dist = pts @ n + d
    cams = centros_camaras(camaras) if camaras else np.empty((0, 6))
    if len(cams):
        # Coherencia: las cámaras deben estar alrededor de la escena y mirar hacia ella.
        centro_escena = (lo + hi) / 2
        lejos = np.median(np.linalg.norm(cams[:, :3] - centro_escena, axis=1))
        mirado = punto_mirado(cams)
        if not (0.05 * diag < lejos < 20 * diag) or np.any(mirado < lo - 0.25 * diag) or np.any(mirado > hi + 0.25 * diag):
            log("cámaras no coherentes con la superficie: se orienta sin ellas")
            cams = np.empty((0, 6))
    if len(cams):
        arriba = np.median(cams[:, :3] @ n + d) > 0
        log(f"orientación por {len(cams)} cámaras")
    else:
        arriba = (dist > 3 * umbral).sum() >= (dist < -3 * umbral).sum()
    if not arriba:
        n, d, dist = -n, -d, -dist

    # Rotar para que la normal de la mesa sea +Y y llevar la mesa a y = 0.
    R = trimesh.geometry.align_vectors(n, [0, 1, 0])
    p = pts @ R[:3, :3].T
    y0 = float(np.median(p[np.abs(dist) < umbral][:, 1]))
    p[:, 1] -= y0
    alto = p[p[:, 1] > 2 * umbral]
    if len(alto) < 200:
        raise RuntimeError("No se distingue el plato de la mesa. Graba más cerca y con el plato entero en el encuadre.")
    # Centro: el punto al que miran las cámaras (se graba dando la vuelta al plato); si no se
    # conocen, la mediana de lo que sobresale. Borde: donde la altura mediana vuelve a la mesa.
    centro = (R[:3, :3] @ punto_mirado(cams))[[0, 2]] if len(cams) else np.median(alto[:, [0, 2]], axis=0)
    if botella is not None:
        if frac < .10:
            raise ValueError("No se ve suficiente mesa. Incluye la base y parte de la mesa en toda la vuelta.")
        from botella import perfil_botella
        centro, h, radios = perfil_botella(p, centro, umbral, botella)
        T = np.eye(4)
        T[:3, 3] = [-centro[0], -y0, -centro[1]]
        return {"M": (T @ R).tolist(), "umbral": umbral, "radio": float(radios.max()),
                "altura": float(h), "botella": radios.tolist()}
    # Color: un plato llano queda casi a ras de mesa (solo por altura no se distingue); su color sí.
    es_plato = None
    color = None
    if colores is not None:
        primero = borde_del_plato(p, centro, umbral, diag) or 0.05 * diag
        color = color_de_plato(p, colores, umbral, centro, primero)
        if color:
            cent, k = color
            grupo = np.argmin(((colores[:, None, :].astype(float) - cent[None]) ** 2).sum(-1), axis=1)
            es_plato = (p[:, 1] > 2 * umbral) | (grupo == k)
            log(f"color del plato: RGB {cent[k].astype(int).tolist()} (distinto de la mesa)")
    radio = None
    for _ in range(2):
        radio_nuevo = borde_del_plato(p, centro, umbral, diag, es_plato)
        if radio_nuevo is None:
            break
        radio = radio_nuevo
        dentro_r = alto[np.linalg.norm(alto[:, [0, 2]] - centro, axis=1) <= radio]
        if len(dentro_r) > 200:
            centro = np.median(dentro_r[:, [0, 2]], axis=0)
    if radio is None:
        radio = float(np.percentile(np.linalg.norm(alto[:, [0, 2]] - centro, axis=1), 99)) * 1.08
    # Plato llano: unos milímetros sobre la mesa, más bajo que el margen de ruido de cada punto, pero
    # la mediana de cada anillo sí lo separa (la mesa da ~0). Si sigue habiendo plato tras la comida,
    # el borde se busca más fuera.
    llano = borde_plato_llano(p, centro, umbral, diag, radio)
    if llano:
        log(f"plato llano bajo la comida: borde de {radio / diag:.3f} a {llano / diag:.3f} de la escena")
        radio = llano
    silueta = contorno_escena(p, centro, umbral, radio, es_plato, bool(llano))
    if silueta:
        centro, bordes = silueta
        radio = float(bordes.max())
        log(f"plato no redondo: proporción {bordes.max() / bordes.min():.2f}, se recorta por su silueta")
    log(f"plato de radio {radio / diag:.3f} de la escena")
    T = np.eye(4)
    T[:3, 3] = [-centro[0], -y0, -centro[1]]
    out = {"M": (T @ R).tolist(), "umbral": umbral, "radio": radio, "diag": diag, "llano": bool(llano)}
    if silueta:
        out["contorno"] = [float(x) for x in bordes]
    if color:
        out["colores"] = color[0].tolist()
        out["color_plato"] = color[1]
    return out


def sanear(mesh):
    """RealityScan se cae al desplegar la textura si la malla tiene aristas compartidas por más de
    dos caras o caras degeneradas: se quitan (dejan agujeros minúsculos)."""
    for _ in range(4):
        malas = mesh.area_faces <= 1e-12
        aristas = np.sort(mesh.edges, axis=1)
        _, inv, cuenta = np.unique(aristas, axis=0, return_inverse=True, return_counts=True)
        por_cara = cuenta[inv.reshape(-1)].reshape(-1, 3)
        malas |= (por_cara > 2).any(axis=1)
        if not malas.any():
            break
        mesh.update_faces(~malas)
        mesh.remove_unreferenced_vertices()
    return mesh


def borde_plato_llano(p, centro, umbral, diag, desde):
    r = np.linalg.norm(p[:, [0, 2]] - centro, axis=1)
    y = p[:, 1]
    paso = diag * 0.004
    k0 = int(desde / paso)
    meds = []
    for k in range(k0, k0 + int(0.25 * diag / paso)):
        sel = (r >= k * paso) & (r < (k + 1) * paso)
        meds.append(float(np.median(y[sel])) if sel.sum() >= 30 else 0.0)
    if len(meds) < 4 or min(meds[:2]) < 0.4 * umbral:
        return None                       # justo tras la comida ya está la mesa: no hay plato llano
    bajos = 0
    for i, m in enumerate(meds):
        if m < 0.2 * umbral:
            bajos += 1
            if bajos >= 2:
                return (k0 + i - 1) * paso
        else:
            bajos = 0
    return None


def contorno_escena(p, centro, umbral, radio, es_plato=None, llano=False, sectores=72):
    """Sin tapete: silueta del plato vista desde arriba cuando no es redonda. Devuelve (centro, radio por sector) o None
    si es casi redonda o no se distingue bien, y entonces vale el círculo de siempre."""
    from scipy import ndimage
    celda, tope = radio / 45, 3.2 * radio
    q = p[:, [0, 2]] - centro
    cerca = (np.abs(q) < tope).all(1)
    n = int(2 * tope / celda) + 1
    ij = ((q[cerca] + tope) / celda).astype(int)
    k, y = ij[:, 0] * n + ij[:, 1], p[cerca, 1]
    cuenta = np.bincount(k, minlength=n * n)
    if es_plato is None or llano:
        nivel = .35 * umbral if llano else 1.7 * umbral
        # Media por celda sin puntos disparados: con pocos puntos basta para separar mesa y plato.
        alto = np.bincount(k, weights=np.clip(y, -2 * umbral, 12 * umbral), minlength=n * n) / np.maximum(cuenta, 1)
        ocupa = alto > nivel
    else:
        ocupa = np.bincount(k, weights=es_plato[cerca], minlength=n * n) > .5 * cuenta
    vista = cuenta.reshape(n, n) > 0
    m = ocupa.reshape(n, n) & vista
    # Celdas sin puntos (zonas blancas): cuentan si quedan rodeadas de plato.
    m = ndimage.binary_opening(ndimage.binary_fill_holes(ndimage.binary_closing(m, iterations=2)), iterations=3)
    grupos, total = ndimage.label(m)
    if not total:
        return None
    ejes = (np.arange(n) + .5) * celda - tope
    gx, gz = np.meshgrid(ejes, ejes, indexing="ij")
    dentro = grupos[(np.hypot(gx, gz) < .5 * radio) & (grupos > 0)]
    if not len(dentro):
        return None
    g = grupos == np.bincount(dentro).argmax()
    if g[[0, -1]].any() or g[:, [0, -1]].any():
        return None  # se pierde en la mesa: no hay silueta clara
    x, z = gx[g], gz[g]
    from scipy.spatial import ConvexHull
    hull = ConvexHull(np.vstack([np.c_[x + i, z + j] for i in (-celda / 2, celda / 2) for j in (-celda / 2, celda / 2)]))
    if len(x) * celda ** 2 < .93 * hull.volume:
        return None  # un vaso o un cubierto pegado al plato no es su forma
    c = np.array([x.min() + x.max(), z.min() + z.max()]) / 2
    r, s = np.hypot(x - c[0], z - c[1]), (np.mod(np.arctan2(z - c[1], x - c[0]), 2 * np.pi) * sectores / (2 * np.pi)).astype(int) % sectores
    ext = np.array([r[s == i].max() if (s == i).any() else np.nan for i in range(sectores)])
    if np.isnan(ext).any():
        return None
    ext = ndimage.median_filter(ext, 3, mode="wrap")
    if ext.max() < 1.15 * ext.min():
        return None
    return centro + c, 1.03 * np.maximum(ext, ndimage.maximum_filter1d(ext, 3, mode="wrap") * .985) + 1.5 * celda


def como_redondo(a, xz):
    """Factor que lleva la silueta del plato a un círculo de radio a["radio"]. 1 si ya es redondo."""
    if "contorno" not in a:
        return np.ones(len(xz))
    from reparar_plato import por_angulo
    return a["radio"] / por_angulo(np.asarray(a["contorno"]), np.arctan2(xz[:, 1], xz[:, 0]))


def en_marco(a, v):
    M = np.array(a["M"])
    return v @ M[:3, :3].T + M[:3, 3]


def caras_del_plato(mesh, a, minimo=0.03, colores=None):
    """Máscara de caras del plato: dentro del círculo, por encima de la mesa y sin restos sueltos."""
    v = en_marco(a, mesh.vertices)
    caras = mesh.faces
    k = como_redondo(a, v[:, [0, 2]])
    horiz = np.linalg.norm(v[:, [0, 2]], axis=1) * k
    y = v[:, 1]
    u = a["umbral"]
    radio = radio_sin_mesa(v * np.c_[k, np.ones(len(k)), k], a["radio"], u)
    if radio < a["radio"]:
        log(f"franja de mesa descartada: {1-radio/a['radio']:.1%} del radio")
    dentro = (horiz[caras] <= radio).all(axis=1)
    sobre_mesa = y[caras].max(axis=1) > u   # quita la mesa (caras planas a la altura 0)
    if a.get("llano"):
        sobre_mesa[:] = True                 # dentro del borde de un plato llano todo es plato o comida
    if colores is not None and "colores" in a:
        # Plato llano a ras de mesa: se queda si tiene el color del plato
        c = colores[caras].astype(float).mean(axis=1)
        cent = np.array(a["colores"])
        sobre_mesa |= np.argmin(((c[:, None, :] - cent[None]) ** 2).sum(-1), axis=1) == a["color_plato"]
    no_debajo = y[caras].min(axis=1) > -u   # y lo que queda por debajo de ella
    mascara = dentro & sobre_mesa & no_debajo
    # Restos sueltos (trozos de mesa o del fondo): se quedan las piezas con área apreciable.
    idx = np.flatnonzero(mascara)
    sub = trimesh.Trimesh(mesh.vertices, caras[idx], process=False)
    piezas = trimesh.graph.connected_components(sub.face_adjacency, nodes=np.arange(len(idx)), min_len=1)
    if len(piezas) > 1:
        areas = sub.area_faces
        total = float(areas.sum())
        quedan = np.zeros(len(idx), dtype=bool)
        for p in piezas:
            if areas[p].sum() >= minimo * total:
                quedan[p] = True
        mascara = np.zeros(len(caras), dtype=bool)
        mascara[idx[quedan]] = True
    if mascara.sum() < 200:
        raise RuntimeError("Quedó muy poco del plato tras quitar la mesa.")
    return mascara


def a_marco_final(mesh, a):
    mesh.apply_transform(np.array(a["M"]))
    b = mesh.bounds
    mesh.apply_translation([-(b[0][0] + b[1][0]) / 2, -b[0][1], -(b[0][2] + b[1][2]) / 2])


def resumen(mesh):
    ext = mesh.extents
    log(f"plato: {len(mesh.faces):,} triángulos, proporción ancho/alto {max(ext[0], ext[2]) / max(ext[1], 1e-9):.1f}".replace(",", "."))


def completar_plato(p, a, n_anillos=32, n_sectores=72):
    """En cada anillo paralelo a su borde el plato tiene casi la misma altura. Donde la
    fotogrametría no sacó puntos (zonas blancas o brillantes del plato, o sin fotos), se añaden puntos
    a la altura de ese anillo para que la superficie salga completa. Devuelve (puntos nuevos en el
    marco del plato, índices de los puntos vecinos de los que copiar color)."""
    R = a["radio"] * 0.97
    u = a["umbral"]
    r = np.linalg.norm(p[:, [0, 2]], axis=1) * como_redondo(a, p[:, [0, 2]])
    th = np.arctan2(p[:, 2], p[:, 0])
    sel = (r < R) & (p[:, 1] > u * 0.5) & (p[:, 1] < a["radio"])
    ri = np.minimum((r[sel] / R * n_anillos).astype(int), n_anillos - 1)
    ti = ((th[sel] + np.pi) / (2 * np.pi) * n_sectores).astype(int) % n_sectores
    celda = ri * n_sectores + ti
    cuenta = np.bincount(celda, minlength=n_anillos * n_sectores).reshape(n_anillos, n_sectores)
    ys = p[sel, 1]
    nuevos = []
    rng = np.random.default_rng(3)
    for k in range(n_anillos):
        llenas = cuenta[k] > 0
        if llenas.mean() < 0.35 or llenas.all():
            continue  # anillo sin datos suficientes (o ya completo)
        en_anillo = ri == k
        altura = float(np.median(ys[en_anillo]))
        # Solo anillos de plato (alturas parecidas alrededor); en la comida no se inventa nada.
        medianas = [np.median(ys[en_anillo & (ti == t)]) for t in np.flatnonzero(llenas)]
        p10, p90 = np.percentile(medianas, [10, 90])
        if p90 - p10 > 0.25 * altura + 2 * u:
            continue
        densidad = int(np.clip(np.median(cuenta[k][llenas]), 4, 200))
        for t in np.flatnonzero(~llenas):
            rr = np.sqrt(rng.uniform((k / n_anillos) ** 2, ((k + 1) / n_anillos) ** 2, densidad)) * R
            tt = (t + rng.uniform(0, 1, densidad)) / n_sectores * 2 * np.pi - np.pi
            nuevos.append(np.c_[rr * np.cos(tt), np.full(densidad, altura), rr * np.sin(tt)])
    if not nuevos:
        return np.empty((0, 3))
    nuevos = np.vstack(nuevos)
    nuevos[:, [0, 2]] /= como_redondo(a, nuevos[:, [0, 2]])[:, None]
    return nuevos


def malla_botella(a):
    from botella import superficie
    v, f = superficie(a["altura"], a["botella"], adaptativa=True)
    inv = np.linalg.inv(np.array(a["M"]))
    return trimesh.Trimesh(v @ inv[:3, :3].T + inv[:3, 3], f, process=False)


def modo_puntos(entrada, salida, camaras, ruta_analisis, botella=None, fotos=None, escala=None):
    props, vert, _ = leer_ply(entrada)
    xyz = np.c_[vert["x"], vert["y"], vert["z"]].astype(np.float64)
    log(f"nube densa: {len(xyz):,} puntos".replace(",", "."))
    rng = np.random.default_rng(11)
    muestra = xyz if len(xyz) <= 200000 else xyz[rng.choice(len(xyz), 200000, replace=False)]
    a = buscar_tapete(camaras, fotos, escala)[0] if botella is None else None
    if a:
        p = en_marco(a, xyz)
        quedan = (np.abs(p[:, 0]) <= a["diag"] / 2 * 1.02) & (np.abs(p[:, 2]) <= a["radio"] * 1.02) & (p[:, 1] > -.006) & (p[:, 1] < .45)
        escribir_ply_puntos(salida, props, vert[quedan])
        Path(ruta_analisis).write_text(json.dumps(a), encoding="utf-8")
        return
    a = analizar(muestra, camaras, botella=botella)
    if botella is not None:
        mesh = malla_botella(a)
        escribir_ply_malla(salida, mesh.vertices, mesh.faces)
        Path(ruta_analisis).write_text(json.dumps(a), encoding="utf-8")
        return
    p = en_marco(a, xyz)
    horiz = np.linalg.norm(p[:, [0, 2]], axis=1) * como_redondo(a, p[:, [0, 2]])
    # El plato y un anillo de mesa alrededor (para que la base de la superficie quede bien asentada).
    quedan = (horiz <= a["radio"] * 1.25) & (p[:, 1] > -4 * a["umbral"]) & (p[:, 1] < a["radio"] * 2.5)
    plato = vert[quedan]
    extra = completar_plato(p[quedan], a)
    if len(extra):
        M = np.array(a["M"])
        Minv = np.linalg.inv(M)
        nuevos = np.zeros(len(extra), dtype=vert.dtype)
        orig = extra @ Minv[:3, :3].T + Minv[:3, 3]
        nuevos["x"], nuevos["y"], nuevos["z"] = orig[:, 0], orig[:, 1], orig[:, 2]
        normal = Minv[:3, :3] @ np.array([0.0, 1.0, 0.0])  # hacia arriba, en el marco de COLMAP
        for nombre, valor in zip(("nx", "ny", "nz"), normal):
            if nombre in nuevos.dtype.names:
                nuevos[nombre] = valor
        # Color: el del punto real más cercano (solo orienta; la textura sale de las fotos)
        if all(c in vert.dtype.names for c in ("red", "green", "blue")):
            from scipy.spatial import cKDTree
            _, idx = cKDTree(p[quedan]).query(extra)
            for c in ("red", "green", "blue"):
                nuevos[c] = plato[c][idx]
        plato = np.concatenate([plato, nuevos])
        log(f"plato completado: {len(extra):,} puntos añadidos donde faltaba".replace(",", "."))
    escribir_ply_puntos(salida, props, plato)
    with open(ruta_analisis, "w", encoding="utf-8") as f:
        json.dump(a, f)
    log(f"puntos del plato: {int(quedan.sum()):,} ({quedan.mean():.0%} de la escena)".replace(",", "."))


def faldon(mesh, a):
    """Prolonga el borde exterior del plato hasta la mesa (y = 0): el lateral del plato, que al
    quitar la mesa queda roto, se cierra y recibe después la textura real de las fotos."""
    M = np.array(a["M"])
    Minv = np.linalg.inv(M)
    v = en_marco(a, mesh.vertices)
    filtrado = suavizar(v, np.asarray(mesh.faces), a["radio"], a["umbral"])
    cambios = np.count_nonzero(filtrado[:, 1] != v[:, 1])
    if cambios:
        v = filtrado
        mesh.vertices = v @ Minv[:3, :3].T + Minv[:3, 3]
        log(f"superficie suavizada: {cambios} vértices")
    centros, tapas = parches(v, np.asarray(mesh.faces), a["radio"], a["umbral"])
    if len(centros):
        orig = centros @ Minv[:3, :3].T + Minv[:3, 3]
        mesh = trimesh.Trimesh(np.vstack([mesh.vertices, orig]),
                               np.vstack([mesh.faces, tapas]), process=False)
        v = np.vstack([v, centros])
        log(f"huecos interiores reparados: {len(centros)} ({len(tapas)} caras)")
    # Aristas de borde con su sentido dentro de su cara (i → j): la cara nueva las recorre al revés
    # (j → i), así queda orientada igual que la malla.
    _, inv, cuenta = np.unique(mesh.edges_sorted, axis=0, return_inverse=True, return_counts=True)
    borde = mesh.edges[cuenta[inv.reshape(-1)] == 1]
    if not len(borde):
        return mesh
    exterior = contorno(v, borde, a["radio"])
    if not len(exterior):
        log("perfil exterior incompleto: se conserva la geometría observada")
        return mesh
    todos, caras = lateral(v, exterior, a["radio"])
    if not len(caras):
        return mesh
    todos_orig = todos @ Minv[:3, :3].T + Minv[:3, 3]
    log(f"lateral del plato cerrado hasta la mesa ({len(exterior):,} aristas)".replace(",", "."))
    return trimesh.Trimesh(todos_orig, np.vstack([mesh.faces, caras]), process=False)


def buscar_tapete(camaras, fotos, escala):
    """Marco real a partir del tapete impreso, o None si no aparece en las fotos (camino de siempre)."""
    if not camaras:
        return None, []
    from perfil import camaras_con_foto, situar_tapete, tapete
    try:
        cams = camaras_con_foto(camaras, fotos)
        marco = situar_tapete(cams, escala or 1.0) if len(cams) >= 6 else None
    except Exception as err:  # noqa: BLE001 — sin tapete se sigue como siempre
        log(f"tapete no utilizable ({err})")
        return None, []
    if marco is None:
        log("sin tapete en las fotos: se busca la mesa por su forma")
        return None, cams
    log(f"tapete {marco['formato']}: {marco['tags']} marcadores en {marco['fotos']} fotos, error {marco['error']:.2f} mm")
    t = tapete(marco["formato"])
    a = {"M": marco["M"].tolist(), "umbral": .0015, "radio": t["alto"] / 2000, "diag": t["ancho"] / 1000,
         "tapete": {"formato": marco["formato"], "error": round(marco["error"], 2), "peor": round(marco["peor"], 2),
                    "fotos": marco["fotos"], "blanco": marco["blanco"], "simple": marco["simple"]}}
    return a, cams


def piezas_del_plato(v, f, a):
    """Lo que hay sobre el papel. Se busca en el círculo central y, si el plato es más largo, en toda la hoja."""
    # Mínimo sobre el papel: 2 mm bastan (el papel queda en 0 con décimas de error).
    f = f[(v[f, 1].max(1) > .002) & (v[f, 1].min(1) > -.003) & (v[f, 1].max(1) < .45)]
    centro = (np.hypot(v[:, 0], v[:, 2])[f] < a["radio"]).all(1)
    margen = np.minimum(a["diag"] / 2 - np.abs(v[:, 0]), a["radio"] - np.abs(v[:, 2]))[f].min(1)
    hoja = f[margen > .002]

    def piezas(caras):
        sub = trimesh.Trimesh(v, caras, process=False)
        return trimesh.graph.connected_components(sub.face_adjacency, nodes=np.arange(len(caras)), min_len=1), sub.area_faces

    if (~centro[margen > .002]).any():
        grupos, areas = piezas(hoja)
        plato = max(grupos, key=lambda p: areas[p].sum(), default=[])
        if len(plato) and areas[plato][~centro[margen > .002][plato]].sum() > .01 * areas[plato].sum():
            m = margen[margen > .002][plato] < .006
            if m.any() and np.ptp(v[hoja[plato][m]].reshape(-1, 3)[:, [0, 2]], axis=0).max() > .03:
                raise RuntimeError("El plato se sale del tapete. Céntralo con el lado largo a lo largo del papel o usa el tapete A2, y repite el escaneo.")
            return hoja[plato]
    f = f[centro]
    grupos, areas = piezas(f)
    total = float(areas.sum())
    if len(f) < 500 or total < .002:
        raise RuntimeError("No se ve ningún plato sobre el tapete. Colócalo en el centro y repite el escaneo.")
    return f[np.concatenate([p for p in grupos if areas[p].sum() >= .02 * total])]


def plato_medido(mesh, a, cams, biblioteca=None, ruta_oculto=None):
    """Con la mesa exacta en y = 0: recorta sin adivinar, mide la vajilla y rehace su borde.
    Trabaja en metros y devuelve la malla en las coordenadas de la escena, lista para texturizar."""
    from reparar_plato import contorno_exacto, medidas, rehacer_vajilla
    M = np.array(a["M"])
    Minv = np.linalg.inv(M)
    v = en_marco(a, mesh.vertices)
    f = np.asarray(mesh.faces)
    f = piezas_del_plato(v, f, a)
    pts, _ = trimesh.sample.sample_surface(trimesh.Trimesh(v, f, process=False), 400000, seed=5)
    vajilla = contorno_exacto(np.asarray(pts), float(np.hypot(a["diag"] / 2, a["radio"])))
    direcciones = None
    if cams:
        C = np.array([c["C"] for c in cams]) @ M[:3, :3].T + M[:3, 3]
        direcciones = C / np.linalg.norm(C, axis=1, keepdims=True)
    hecho = None
    if vajilla:
        ancho = 100 * np.array(medidas(vajilla["ajuste"]))
        conocida = next((p for p in (biblioteca or []) if p.get("widthCm") and abs(p["widthCm"] - ancho.max()) < .5
                         and abs(p["depthCm"] - ancho.min()) < .5 and abs(p["heightCm"] - 100 * vajilla["alto"]) < .5
                         and abs((p.get("n") or 2.) - vajilla["ajuste"][5]) < 1.2), None)
        if conocida:
            log(f"vajilla conocida: {conocida.get('name') or 'sin nombre'}")
        hecho = rehacer_vajilla(v, f, vajilla, direcciones, conocida)
    if hecho:
        tv, tf, ov, of, resumen_plato = hecho
        a["vajilla"] = {**resumen_plato, "forma": vajilla["forma"], "errorMm": round(1000 * vajilla["error"], 2)}
        a["ajuste"], a["alto"] = vajilla["ajuste"].tolist(), vajilla["alto"]
        a["centro"] = [float(x) for x in vajilla["ajuste"][:2]]
        if ruta_oculto:
            np.savez_compressed(ruta_oculto, v=ov, f=of)
            a["oculto"] = str(ruta_oculto)
        log(f"vajilla medida: {vajilla['forma']} de {resumen_plato['widthCm']} x {resumen_plato['depthCm']} cm y {resumen_plato['heightCm']} cm de alto; borde rehecho")
        mesh = trimesh.Trimesh(tv @ Minv[:3, :3].T + Minv[:3, 3], tf, process=False)
    else:
        # Tabla, hoja, bol irregular o comida que tapa el borde: se conserva lo observado y se cierra hasta la mesa.
        log("vajilla sin borde regular: se conserva su forma y se cierra el lateral")
        usados = np.unique(f)
        lo, hi = np.percentile(v[usados][:, [0, 2]], [.5, 99.5], axis=0)
        c = (lo + hi) / 2
        a["centro"] = [float(x) for x in c]
        T = np.eye(4)
        T[[0, 2], 3] = -c
        b = {**a, "M": (T @ M).tolist(), "radio": float(np.percentile(np.hypot(*(v[usados][:, [0, 2]] - c).T), 99))}
        limpia = trimesh.Trimesh(mesh.vertices, f, process=False)
        limpia.remove_unreferenced_vertices()
        mesh = faldon(limpia, b)
    return sanear(mesh)


def final_medido(mesh, uv, textura, salida, a, camaras, fotos):
    """Con tapete: tamaño real sin ajustes posteriores, base en la mesa y parte no vista del tono de la vajilla."""
    from PIL import Image
    from calidad_3d import ceramica
    from reparar_plato import coordenadas_anillo
    M = np.array(a["M"])
    T = np.eye(4)
    T[[0, 2], 3] = -np.array(a["centro"])
    mesh.apply_transform(T @ M)
    img = Image.open(textura).convert("RGB") if isinstance(textura, str) else textura.convert("RGB")
    soporte = None
    if "oculto" in a and Path(a["oculto"]).exists():
        o = np.load(a["oculto"])
        q = np.array(a["ajuste"])
        q[:2] = 0
        rad = coordenadas_anillo(np.asarray(mesh.vertices)[:, [0, 2]], q)[mesh.faces]
        tono = ceramica(img, uv.reshape(-1, 2), rad.reshape(-1))
        tono = np.array([225, 222, 216], np.uint8) if tono is None else tono
        soporte = (o["v"] + [T[0, 3], 0, T[2, 3]], o["f"], tono)
    base = float(np.asarray(mesh.vertices)[:, 1].min())
    if base > .0005 and soporte is None:
        mesh.apply_translation([0, -base, 0])
    nota = anotar_parecido(mesh, uv, img, T @ M, camaras, fotos)
    v = np.asarray(mesh.vertices)
    alto = v[:, 1].max()
    b = a["tapete"].get("blanco")
    if soporte is not None:
        soporte = (*soporte[:2], np.asarray(equilibrar(Image.new("RGB", (1, 1), tuple(map(int, soporte[2]))), b))[0, 0])
    exportar(mesh, uv, equilibrar(img, b), salida, soporte=soporte)
    todo = v if soporte is None else np.vstack([v, soporte[0]])
    ext = np.ptp(todo, axis=0)
    a["resultado"] = {"anchoCm": round(100 * float(max(ext[0], ext[2])), 1), "fondoCm": round(100 * float(min(ext[0], ext[2])), 1),
                      "altoCm": round(100 * float(alto), 1), "medido": True, "tapeteErrorMm": a["tapete"]["error"], **nota}


def anotar_parecido(mesh, uv, img, M, camaras, fotos):
    """Compara el modelo con las fotos reales. Nunca impide terminar: sin nota, decide una persona."""
    if not camaras:
        return {}
    try:
        from calidad_3d import parecido
        from perfil import camaras_con_foto
        nota = parecido(np.asarray(mesh.vertices), np.asarray(mesh.faces), uv, img, camaras_con_foto(camaras, fotos), np.linalg.inv(M))
        if nota:
            log(f"parecido con las fotos: {nota['parecido']}/100 (detalle {nota['detalle']}, color {nota['color']}, contorno {nota['contorno']})")
        return nota or {}
    except Exception as err:  # noqa: BLE001
        log(f"no se pudo comparar con las fotos ({err})")
        return {}


def modo_malla(entrada, salida, ruta_analisis, camaras=None, fotos=None, biblioteca=None):
    a = json.load(open(ruta_analisis, encoding="utf-8"))
    if "tapete" in a:
        from perfil import camaras_con_foto
        _, vert, caras = leer_ply(entrada)
        mesh = trimesh.Trimesh(np.c_[vert["x"], vert["y"], vert["z"]], caras, process=False)
        mesh = plato_medido(mesh, a, camaras_con_foto(camaras, fotos), biblioteca, Path(ruta_analisis).with_name("oculto.npz"))
        escribir_ply_malla(salida, mesh.vertices, mesh.faces)
        Path(ruta_analisis).write_text(json.dumps(a), encoding="utf-8")
        return
    _, vert, caras = leer_ply(entrada)
    mesh = trimesh.Trimesh(np.c_[vert["x"], vert["y"], vert["z"]], caras, process=False)
    mesh.update_faces(caras_del_plato(mesh, a, minimo=0.10))
    mesh.remove_unreferenced_vertices()
    mesh = faldon(mesh, a)
    escribir_ply_malla(salida, mesh.vertices, mesh.faces)
    log(f"superficie del plato: {len(mesh.faces):,} triángulos".replace(",", "."))


def modo_revisar(camaras, salida, total, escala=None, con_tapete=False, zona=None):
    """Tras situar las fotos y antes del cálculo largo: ¿sirven? De paso deja leído el tapete para los pasos siguientes."""
    from perfil import camaras_con_foto, revisar_fotos, zona_tapete
    a, cams = (buscar_tapete(camaras, None, escala) if con_tapete else (None, camaras_con_foto(camaras)))
    r = revisar_fotos(cams, total, a)
    log(f"fotos situadas: {r['situadas']} de {r['total']}" + (f" · hueco mayor {r['hueco']['grados']}°" if r["hueco"] else ""))
    if a and zona and Path(zona).exists():
        texto = zona_tapete(Path(zona).read_text(encoding="utf-8"), a["M"], a["diag"], 2 * a["radio"])
        r["zona"] = texto is not None
        if texto:
            Path(zona).write_text(texto, encoding="utf-8")
    Path(salida).write_text(json.dumps({**r, "marco": a}), encoding="utf-8")


def modo_rs_malla(entrada, salida, camaras, ruta_analisis, botella=None, escala=None, biblioteca=None, revision=None):
    """Superficie de toda la escena de RealityScan → solo el plato (con el lateral cerrado), en sus
    coordenadas, para que RealityScan le ponga la textura. Guarda el análisis para el paso final."""
    colores = None
    cargado = trimesh.load(entrada, force="mesh", process=False)
    mesh = trimesh.Trimesh(cargado.vertices, cargado.faces, process=False)
    vc = getattr(cargado.visual, "vertex_colors", None)
    if cargado.visual.kind == "vertex" and vc is not None and len(vc) == len(mesh.vertices) and np.ptp(vc[:, :3]) > 0:
        colores = vc[:, :3].astype(np.float64)
    log(f"superficie de RealityScan: {len(mesh.faces):,} triángulos{' con color' if colores is not None else ''}".replace(",", "."))
    # RealityScan cierra la superficie con «tapas» planas en los bordes de la zona reconstruida
    # (la de abajo parece una mesa enorme). Se quitan las caras pegadas a esos bordes.
    lo, hi = mesh.bounds
    eps = (hi - lo) * 0.002
    v = mesh.vertices[mesh.faces]
    tapa = np.zeros(len(mesh.faces), dtype=bool)
    for eje in range(3):
        tapa |= (np.abs(v[:, :, eje] - lo[eje]) < eps[eje]).all(axis=1)
        tapa |= (np.abs(v[:, :, eje] - hi[eje]) < eps[eje]).all(axis=1)
    # …y los triángulos enormes de relleno (cientos de veces mayores que los de la superficie real)
    area = mesh.area_faces
    tapa |= area > 50 * float(np.median(area))
    if tapa.any():
        mesh.update_faces(~tapa)
        if colores is not None:
            usados = np.unique(mesh.faces)
            colores = colores[usados]
        mesh.remove_unreferenced_vertices()
        log(f"quitadas {int(tapa.sum()):,} caras de relleno en los bordes de la zona".replace(",", "."))
    leido = json.loads(Path(revision).read_text(encoding="utf-8")).get("marco") if revision and Path(revision).exists() else None
    if leido and botella is None:
        from perfil import camaras_con_foto
        a, cams = leido, camaras_con_foto(camaras)
    else:
        a, cams = buscar_tapete(camaras, None, escala) if botella is None else (None, [])
    if a:
        mesh = plato_medido(mesh, a, cams, biblioteca, Path(ruta_analisis).with_name("oculto.npz"))
        mesh.export(salida, include_normals=False, include_texture=False)
        Path(ruta_analisis).write_text(json.dumps(a), encoding="utf-8")
        log(f"plato: {len(mesh.faces):,} triángulos".replace(",", "."))
        return
    muestras, cara = trimesh.sample.sample_surface(mesh, 120000, seed=5)
    col_m = colores[mesh.faces[cara]].mean(axis=1) if colores is not None else None
    # Solo el entorno del plato: lo que rodea el punto al que miran las cámaras.
    cams = centros_camaras(camaras) if camaras else np.empty((0, 6))
    if len(cams) >= 5:
        mirado = punto_mirado(cams)
        dist = float(np.median(np.linalg.norm(cams[:, :3] - mirado, axis=1)))
        cerca = np.linalg.norm(muestras - mirado, axis=1) < 0.8 * dist
        if cerca.sum() > 5000:
            muestras = muestras[cerca]
            col_m = col_m[cerca] if col_m is not None else None
            log(f"análisis en el entorno del plato ({cerca.mean():.0%} de la escena)")
    a = analizar(muestras, camaras, col_m, botella)
    if botella is not None:
        mesh = malla_botella(a)
    else:
        mesh.update_faces(caras_del_plato(mesh, a, minimo=0.10, colores=colores))
        mesh.remove_unreferenced_vertices()
        mesh = sanear(faldon(mesh, a))
    mesh.export(salida, include_normals=False, include_texture=False)
    with open(ruta_analisis, "w", encoding="utf-8") as f:
        json.dump(a, f)
    log(f"plato: {len(mesh.faces):,} triángulos".replace(",", "."))


def modo_final(entrada, salida, ruta_analisis, camaras=None, fotos=None):
    a = json.load(open(ruta_analisis, encoding="utf-8"))
    mesh, uv, textura = cargar(entrada)
    if "botella" in a and (uv is None or textura is None):
        raise ValueError("La botella no tiene textura. Revisa la iluminación y la visibilidad de la etiqueta.")
    if "tapete" in a and uv is not None and textura is not None:
        final_medido(mesh, uv, textura, salida, a, camaras, fotos)
        Path(ruta_analisis).write_text(json.dumps(a), encoding="utf-8")
        resumen(mesh)
        return
    antes = np.asarray(mesh.vertices)[:1].copy()
    a_marco_final(mesh, a)
    if uv is not None and textura is not None:
        from PIL import Image
        T = np.array(a["M"])
        T[:3, 3] += np.asarray(mesh.vertices)[0] - (antes[0] @ T[:3, :3].T + T[:3, 3])
        img = Image.open(textura).convert("RGB") if isinstance(textura, str) else textura.convert("RGB")
        a["resultado"] = anotar_parecido(mesh, uv, img, T, camaras, fotos)
        Path(ruta_analisis).write_text(json.dumps(a), encoding="utf-8")
    if "botella" in a:
        from botella import verificar_continuidad
        verificar_continuidad(mesh.vertices, mesh.faces)
    exportar(mesh, uv, textura, salida, botella="botella" in a, reparar=True)
    resumen(mesh)


def limpiar(entrada, salida, camaras=None):
    """Todo de una vez sobre una malla (texturizada o no)."""
    mesh, uv, textura = cargar(entrada)
    if uv is not None:
        log(f"malla con textura ({len(mesh.faces):,} triángulos)".replace(",", "."))
    if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) < 100:
        raise RuntimeError("La reconstrucción no tiene una malla utilizable.")
    # Puntos repartidos por superficie: la mesa es lo que más área ocupa, aunque el plato tenga
    # más vértices (una malla fina en el plato y gruesa en la mesa).
    muestras, _ = trimesh.sample.sample_surface(mesh, 60000, seed=5)
    a = analizar(muestras, camaras)
    mesh, uv = quedarse(mesh, uv, caras_del_plato(mesh, a))
    a_marco_final(mesh, a)
    exportar(mesh, uv, textura, salida)
    resumen(mesh)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--entrada")
    p.add_argument("--salida", required=True)
    p.add_argument("--camaras")
    p.add_argument("--modo", choices=["escena", "puntos", "malla", "final", "rs-malla", "revisar"], default="escena")
    p.add_argument("--analisis")
    p.add_argument("--botella", type=float, help="altura / diámetro medidos")
    p.add_argument("--fotos", help="carpeta de las fotos (si las cámaras vienen de COLMAP)")
    p.add_argument("--escala-tapete", type=float, default=1.0, help="lo que mide la línea de 10 cm impresa, entre 10")
    p.add_argument("--platos", help="JSON con la vajilla ya medida del restaurante")
    p.add_argument("--total", type=int, default=0, help="fotos que se enviaron")
    p.add_argument("--tapete", action="store_true", help="el escaneo se hizo sobre el tapete")
    p.add_argument("--zona", help="zona de cálculo de RealityScan que se ajusta al tapete")
    p.add_argument("--revision", help="resultado de --modo revisar, para no leer el tapete dos veces")
    a = p.parse_args()
    if a.modo != "revisar" and not a.entrada:
        p.error("falta --entrada")
    try:
        platos = json.loads(Path(a.platos).read_text(encoding="utf-8")) if a.platos else None
        if a.modo == "puntos":
            modo_puntos(a.entrada, a.salida, a.camaras, a.analisis, a.botella, a.fotos, a.escala_tapete)
        elif a.modo == "malla":
            modo_malla(a.entrada, a.salida, a.analisis, a.camaras, a.fotos, platos)
        elif a.modo == "revisar":
            modo_revisar(a.camaras, a.salida, a.total, a.escala_tapete, a.tapete, a.zona)
        elif a.modo == "rs-malla":
            modo_rs_malla(a.entrada, a.salida, a.camaras, a.analisis, a.botella, a.escala_tapete, platos, a.revision)
        elif a.modo == "final":
            modo_final(a.entrada, a.salida, a.analisis, a.camaras, a.fotos)
        else:
            limpiar(a.entrada, a.salida, a.camaras)
        return 0
    except Exception as err:  # noqa: BLE001
        print(f"ERROR: {err}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
