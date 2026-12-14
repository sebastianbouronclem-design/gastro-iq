"""Gastro IQ · deja solo el plato de una reconstrucción por fotogrametría (COLMAP).

La fotogrametría reconstruye el plato *y la mesa*. Este paso:
  1. encuentra el plano de la mesa (RANSAC sobre los vértices),
  2. lo pone horizontal (+Y arriba) y a la altura 0,
  3. se queda con lo que sobresale de la mesa en un círculo alrededor del plato,
  4. elimina la mesa y los restos sueltos, y exporta en GLB con su textura.
La escala la ajusta después el servidor con el tamaño real del plato.

Uso: python limpiar_escena.py --entrada textured.obj --salida plato.glb [--camaras images.txt]
     --camaras: images.txt de COLMAP (modelo en texto); las cámaras están por encima de la mesa,
     así se sabe con seguridad qué lado es «arriba».
"""
import argparse
import sys
from pathlib import Path

import numpy as np
import trimesh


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


def centros_camaras(ruta):
    """Centros de cámara de un images.txt de COLMAP: C = -Rᵀ·t (cuaternión qw qx qy qz)."""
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


def cargar(entrada):
    if entrada.lower().endswith(".ply"):
        r = leer_ply_texturizado(entrada)
        if r:
            return r
    mesh = trimesh.load(entrada, force="mesh", process=False)
    uv = None
    if isinstance(mesh, trimesh.Trimesh) and isinstance(mesh.visual, trimesh.visual.TextureVisuals) and mesh.visual.uv is not None:
        # Las caras unidas conservan su uv por cara; la topología se rehace uniendo vértices por posición.
        uv = mesh.visual.uv[mesh.faces]
        img = mesh.visual.material.image if hasattr(mesh.visual.material, "image") else None
        unida = trimesh.Trimesh(mesh.vertices, mesh.faces, process=False)
        unida.merge_vertices(merge_tex=True, merge_norm=True)
        return unida, uv, img
    return mesh, None, None


def exportar(mesh, uv, textura, salida):
    if uv is None:
        mesh.export(salida)
        return
    # Se desdobla cada cara para llevar su propia coordenada de textura.
    from PIL import Image
    img = Image.open(textura).convert("RGB") if isinstance(textura, str) else textura
    v = mesh.vertices[mesh.faces].reshape(-1, 3)
    f = np.arange(len(v)).reshape(-1, 3)
    material = trimesh.visual.material.PBRMaterial(baseColorTexture=img, metallicFactor=0.0, roughnessFactor=0.9)
    visual = trimesh.visual.TextureVisuals(uv=uv.reshape(-1, 2), material=material)
    trimesh.Trimesh(v, f, visual=visual, process=False).export(salida)


def quedarse(mesh, uv, mascara):
    mesh.update_faces(mascara)
    mesh.remove_unreferenced_vertices()
    return mesh, (uv[mascara] if uv is not None else None)


def borde_del_plato(pts, centro, umbral, diag):
    """Recorre anillos desde el centro: el plato sobresale; el borde es donde la altura mediana
    vuelve al nivel de la mesa en dos anillos seguidos."""
    r = np.linalg.norm(pts[:, [0, 2]] - centro, axis=1)
    y = pts[:, 1]
    paso = diag * 0.004
    visto, bajos = False, 0
    for k in range(1, int(0.5 * diag / paso)):
        sel = (r >= (k - 1) * paso) & (r < k * paso)
        if sel.sum() < 20:
            continue
        med = float(np.median(y[sel]))
        if med > 3 * umbral:
            visto, bajos = True, 0
        elif visto and med < 1.5 * umbral:
            bajos += 1
            if bajos >= 2:
                return (k - 2) * paso * 1.05
    return None


def limpiar(entrada, salida, camaras=None):
    mesh, uv, textura = cargar(entrada)
    if uv is not None:
        log(f"malla con textura ({len(mesh.faces):,} triángulos)".replace(",", "."))
    if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) < 100:
        raise RuntimeError("La reconstrucción no tiene una malla utilizable.")
    v = mesh.vertices
    diag = float(np.linalg.norm(v.max(0) - v.min(0)))
    umbral = diag * 0.006
    # El plano se busca sobre puntos repartidos por superficie: la mesa es lo que más área ocupa,
    # aunque el plato tenga más vértices (una malla fina en el plato y gruesa en la mesa).
    muestras, _ = trimesh.sample.sample_surface(mesh, 30000, seed=5)
    n, d, frac = plano_mesa(muestras, umbral)
    # El umbral inicial depende del tamaño de toda la escena y puede superar la altura del plato
    # (unos 2 cm). Se ajusta al grosor real de la mesa: el ruido de los puntos que caen en ella.
    cerca = np.abs(muestras @ n + d)
    cerca = cerca[cerca < umbral]
    if len(cerca) > 100:
        ruido = 1.4826 * float(np.median(cerca))
        umbral = max(min(umbral, 4 * ruido), diag * 0.0008)
    log(f"mesa encontrada ({frac:.0%} de la superficie), margen {umbral / diag:.4f} de la escena")

    # «Arriba» es el lado de la mesa donde están las cámaras (si se conocen); si no, el lado
    # con más superficie cerca del centro de la escena (el plato sobresale de la mesa).
    dist = v @ n + d
    cams = centros_camaras(camaras) if camaras else np.empty((0, 6))
    if len(cams):
        arriba = np.median(cams[:, :3] @ n + d) > 0
        log(f"orientación por {len(cams)} cámaras")
    else:
        arriba = (dist > 3 * umbral).sum() >= (dist < -3 * umbral).sum()
    if not arriba:
        n, d, dist = -n, -d, -dist

    # Rotar para que la normal de la mesa sea +Y y llevar la mesa a y = 0.
    R = trimesh.geometry.align_vectors(n, [0, 1, 0])
    mesh.apply_transform(R)
    v = mesh.vertices
    y0 = float(np.median(v[np.abs(dist) < umbral] @ np.array([0, 1, 0])))
    mesh.apply_translation([0, -y0, 0])
    v = mesh.vertices

    # Zona del plato: lo que sobresale de la mesa, alrededor de su centro. Se mide sobre puntos
    # repartidos por superficie (no por vértice): un plato liso tiene pocos vértices pero mucha área.
    pts, _ = trimesh.sample.sample_surface(mesh, 60000, seed=3)
    alto = pts[pts[:, 1] > 2 * umbral]
    if len(alto) < 200:
        raise RuntimeError("No se distingue el plato de la mesa. Graba más cerca y con el plato entero en el encuadre.")
    # Centro: el punto al que miran las cámaras (se graba dando la vuelta al plato); si no se
    # conocen, la mediana de lo que sobresale. Borde: donde la altura mediana vuelve a la mesa.
    if len(cams):
        centro = (R[:3, :3] @ punto_mirado(cams))[[0, 2]]
    else:
        centro = np.median(alto[:, [0, 2]], axis=0)
    radio = None
    for _ in range(2):
        radio_nuevo = borde_del_plato(pts, centro, umbral, diag)
        if radio_nuevo is None:
            break
        radio = radio_nuevo
        dentro_r = alto[np.linalg.norm(alto[:, [0, 2]] - centro, axis=1) <= radio]
        if len(dentro_r) > 200:
            centro = np.median(dentro_r[:, [0, 2]], axis=0)
    if radio is None:
        xz = alto[:, [0, 2]]
        radio = float(np.percentile(np.linalg.norm(xz - centro, axis=1), 99)) * 1.08
    log(f"plato de radio {radio / diag:.3f} de la escena")
    horiz = np.linalg.norm(v[:, [0, 2]] - centro, axis=1)

    caras = mesh.faces
    y = v[:, 1]
    dentro = (horiz[caras] <= radio).all(axis=1)
    sobre_mesa = y[caras].max(axis=1) > umbral   # quita la mesa (caras planas a la altura 0)
    no_debajo = y[caras].min(axis=1) > -umbral   # y lo que queda por debajo de ella
    mesh, uv = quedarse(mesh, uv, dentro & sobre_mesa & no_debajo)

    # Quita restos sueltos (trozos de mesa o del fondo): se quedan las piezas con área apreciable.
    piezas = trimesh.graph.connected_components(mesh.face_adjacency, nodes=np.arange(len(mesh.faces)), min_len=1)
    if len(piezas) > 1:
        areas = mesh.area_faces
        total = float(areas.sum())
        quedan = np.zeros(len(mesh.faces), dtype=bool)
        for p in piezas:
            if areas[p].sum() >= 0.03 * total:
                quedan[p] = True
        mesh, uv = quedarse(mesh, uv, quedan)
    if len(mesh.faces) < 200:
        raise RuntimeError("Quedó muy poco del plato tras quitar la mesa.")
    mesh.apply_translation([-centro[0], -float(mesh.vertices[:, 1].min()), -centro[1]])
    exportar(mesh, uv, textura, salida)
    ext = mesh.extents
    log(f"plato: {len(mesh.faces):,} triángulos, proporción ancho/alto {max(ext[0], ext[2]) / max(ext[1], 1e-9):.1f}".replace(",", "."))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--entrada", required=True)
    p.add_argument("--salida", required=True)
    p.add_argument("--camaras")
    a = p.parse_args()
    try:
        limpiar(a.entrada, a.salida, a.camaras)
        return 0
    except Exception as err:  # noqa: BLE001
        print(f"ERROR: {err}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
