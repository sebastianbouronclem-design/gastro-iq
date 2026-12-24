"""Tratamiento de texturas y ruido geométrico del escaneo guiado."""
import numpy as np


def proteger_atlas(img, uv, margen=24):
    """Extiende el color de las islas UV sin repintar ningún píxel utilizado."""
    from PIL import Image, ImageDraw
    from scipy.ndimage import distance_transform_edt
    rgb = img.convert("RGB")
    if uv is None or not np.size(uv):
        return rgb
    uv = np.asarray(uv).reshape(-1, 3, 2)
    if not np.isfinite(uv).all() or uv.min() < -1e-5 or uv.max() > 1.00001:
        return rgb  # Texturas repetidas o sin referencia fiable.
    w, h = rgb.size
    mask = Image.new("L", (w, h))
    draw = ImageDraw.Draw(mask)
    px = np.clip(uv, 0, 1).copy()
    px[:, :, 1] = 1 - px[:, :, 1]
    px = np.rint(px * [w-1, h-1]).astype(int)
    for tri in px.reshape(-1, 6):
        draw.polygon(tri.tolist(), fill=1)
    # Procesar por bloques acota la memoria del mapa de distancias en atlas 8K.
    out = rgb.copy()
    for y in range(0, h, 512):
        for x in range(0, w, 512):
            x0, y0 = max(0, x-margen), max(0, y-margen)
            box = (x0, y0, min(w, x+512+margen), min(h, y+512+margen))
            valid = np.asarray(mask.crop(box), dtype=bool)
            if not valid.any() or valid.all():
                continue
            block = np.array(rgb.crop(box))
            empty = (~valid) & (block.max(axis=2) < 4)
            if not empty.any():
                continue
            dist, idx = distance_transform_edt(~valid, return_indices=True)
            take = empty & (dist <= margen)
            block[take] = block[idx[0][take], idx[1][take]]
            out.paste(Image.fromarray(block).crop((x-x0, y-y0, min(w,x+512)-x0,
                                                  min(h,y+512)-y0)), (x,y))
    return out


def suavizar(v, caras, radio, ruido):
    """Una pasada vertical limitada sobre interiores de baja pendiente, antes de las UV."""
    if not len(caras) or min(radio, ruido) <= 0:
        return v
    p = np.asarray(v, dtype=float)
    a, b, c = caras.T
    normal = np.cross(p[b]-p[a], p[c]-p[a])
    length = np.linalg.norm(normal, axis=1)
    # Congelar límites, pliegues, caras degeneradas y uniones no manifold.
    fixed = np.zeros(len(p), dtype=bool)
    fixed[caras[normal[:, 1] <= .94 * length]] = True
    edges = caras[:, [0,1,1,2,2,0]].reshape(-1,2)
    pairs, count = np.unique(np.sort(edges, axis=1), axis=0, return_counts=True)
    fixed[pairs[count != 2]] = True
    i, j = edges.T
    n = np.bincount(i, minlength=len(p))
    avg = np.bincount(i, weights=p[j,1], minlength=len(p)) / np.maximum(n,1)
    delta = avg - p[:,1]
    limit = min(.0015*radio, .4*ruido)
    move = (~fixed) & (n >= 4) & (np.abs(delta) <= 3*limit)
    move &= (p[:,1] > limit) & (np.hypot(p[:,0],p[:,2]) < .90*radio)
    out = p.copy()
    out[move,1] += np.clip(.35*delta[move], -limit, limit)
    return out


def normales_suaves(v, f, umbral=.64):
    """Suavizado por posición y ángulo. Conserva los pliegues y cortes del alimento."""
    p = v[f]
    cruz = np.cross(p[:,1]-p[:,0],p[:,2]-p[:,0])
    n = cruz/np.maximum(np.linalg.norm(cruz,axis=1,keepdims=True),1e-24)
    total = np.zeros_like(v,dtype=float)
    for i in range(3):
        np.add.at(total,f[:,i],n)
    total /= np.maximum(np.linalg.norm(total,axis=1,keepdims=True),1e-20)
    normal=total[f]
    ok=(normal*n[:,None,:]).sum(axis=2)>umbral
    return np.where(ok[:,:,None],normal,n[:,None,:]).reshape(-1,3)


def ceramica(img, uv, radios):
    """Muestrea el esmalte junto al borde. Excluye reflejos quemados y fondos negros."""
    puntos=uv[(radios>.80)&(radios<.967)]
    if len(puntos)<12:
        return None
    w,h=img.size
    coords=np.clip(puntos,0,1)
    values=np.asarray(img)[np.rint((1-coords[:,1])*(h-1)).astype(int),
                           np.rint(coords[:,0]*(w-1)).astype(int),:3].astype(float)
    lum=values.mean(axis=1)
    valid=values[(lum>12)&(lum<248)]
    if len(valid)<12:
        return None
    # Selección robusta frente a motivos impresos multicolores.
    chroma=np.ptp(valid,axis=1)
    return np.median(valid[chroma<=np.percentile(chroma,60)],axis=0).astype('uint8')


# ---------------------------------------------------------------------------------------------
# Parecido: el modelo terminado visto desde las cámaras reales, frente a las fotos.
# ---------------------------------------------------------------------------------------------

def dibujar(v, caras, uv, rgb, cam, Minv, muestras, ancho=520):
    """Imagen del modelo desde una cámara (puntos con profundidad) y la misma zona de la foto."""
    import cv2
    from perfil import proyectar
    pts, col, normal = muestras
    mundo = pts @ Minv[:3, :3].T + Minv[:3, 3]
    uvp, z = proyectar(cam, mundo)
    lo, hi = uvp.min(0) - 12, uvp.max(0) + 12
    if z.min() <= 0 or lo[0] < -.12 * cam["w"] or lo[1] < -.12 * cam["h"] or hi[0] > 1.12 * cam["w"] or hi[1] > 1.12 * cam["h"]:
        return None
    k = ancho / (hi - lo).max()
    W, H = np.ceil((hi - lo) * k).astype(int)
    q = ((uvp - lo) * k).astype(int)
    centro = (cam["C"] - Minv[:3, 3]) @ np.linalg.inv(Minv[:3, :3]).T
    delante = ((centro - pts) * normal).sum(1) > 0
    q, zz, c = q[delante], z[delante], col[delante]
    i = q[:, 1] * W + q[:, 0]
    cerca = np.full(W * H, np.inf)
    np.minimum.at(cerca, i, zz)
    ok = zz < cerca[i] * 1.006  # media de los puntos de la superficie visible de cada píxel
    n = np.bincount(i[ok], minlength=W * H)
    img = np.stack([np.bincount(i[ok], weights=c[ok, j], minlength=W * H) for j in range(3)], 1) / np.maximum(n, 1)[:, None]
    A = np.array([[1 / k, 0, lo[0]], [0, 1 / k, lo[1]]])
    foto = cv2.imdecode(np.fromfile(cam["foto"], dtype=np.uint8), cv2.IMREAD_COLOR)[:, :, ::-1]
    if k < .6:  # reducir con filtro para comparar a la misma nitidez
        foto = cv2.GaussianBlur(foto, (0, 0), .45 / k)
    foto = cv2.warpAffine(foto, A, (int(W), int(H)), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
    dentro = (hi[0] < cam["w"] + 12) and (hi[1] < cam["h"] + 12) and lo[0] > -13 and lo[1] > -13
    return img.reshape(H, W, 3), (n > 0).reshape(H, W), foto.astype(float), dentro


def comparar(img, mascara, foto):
    """Detalle, color y contorno, de 0 a 1, de una vista frente a su foto."""
    import cv2
    m = cv2.morphologyEx(mascara.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    falta = (m > 0) & ~mascara
    if falta.any():
        img = cv2.inpaint(np.clip(img, 0, 255).astype(np.uint8), falta.astype(np.uint8), 2, cv2.INPAINT_TELEA).astype(float)
    dentro = cv2.erode(m, np.ones((7, 7), np.uint8)) > 0
    if dentro.sum() < 4000:
        return None
    # La exposición cambia entre fotos: se iguala antes de comparar.
    a, b = img[dentro], foto[dentro]
    gana = np.clip(np.median(b, 0) / np.maximum(np.median(a, 0), 1), .6, 1.6)
    img = img * gana
    x, y = img @ [.299, .587, .114], foto @ [.299, .587, .114]
    # Fuera del plato se copia la foto para que el borde no contamine las ventanas.
    x = np.where(m > 0, x, y)
    g = lambda t: cv2.GaussianBlur(t, (0, 0), 2.2)
    mx, my = g(x), g(y)
    sx, sy, sxy = np.maximum(g(x * x) - mx * mx, 0), np.maximum(g(y * y) - my * my, 0), g(x * y) - mx * my
    ssim = (2 * sxy + 30) / (sx + sy + 30)
    peso = .12 + np.clip(np.sqrt(sy) / 14, 0, 1)
    detalle = float((ssim * peso)[dentro].sum() / peso[dentro].sum())
    dif = np.abs(cv2.GaussianBlur(img, (0, 0), 4) - cv2.GaussianBlur(foto, (0, 0), 4)).mean(2)[dentro]
    color = float(1 - np.clip(np.mean(np.minimum(dif, 60)) / 34, 0, 1))
    # Contorno: donde el modelo termina, en la foto tiene que haber un cambio; si sobra mesa o falta plato, no lo hay.
    suave = cv2.GaussianBlur(foto, (0, 0), 1.1)
    grad = np.sqrt(sum(cv2.Sobel(suave[:, :, c], cv2.CV_64F, 1, 0) ** 2 + cv2.Sobel(suave[:, :, c], cv2.CV_64F, 0, 1) ** 2 for c in range(3)))
    bordes, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    p = max(bordes, key=len)[:, 0]
    p = p[(p[:, 0] > 9) & (p[:, 1] > 9) & (p[:, 0] < m.shape[1] - 9) & (p[:, 1] < m.shape[0] - 9)]
    contorno = None
    if len(p) > 100:
        maximo = cv2.dilate(grad, np.ones((5, 5)))[p[:, 1], p[:, 0]]
        contorno = float(np.mean(maximo > 40))
    return detalle, color, contorno


def parecido(v, caras, uv, textura, cams, Minv, vistas=9, n=1_400_000):
    """Nota de 0 a 100: cuánto se parece el modelo a las fotos. None si no hay suficientes vistas útiles."""
    rgb = np.asarray(textura.convert("RGB"))
    p = v[caras]
    cruz = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    area = np.linalg.norm(cruz, axis=1)
    if area.sum() <= 0:
        return None
    rng = np.random.default_rng(4)
    k = rng.choice(len(caras), n, p=area / area.sum())
    b = rng.random((n, 2))
    b[b.sum(1) > 1] = 1 - b[b.sum(1) > 1]
    w = np.c_[1 - b.sum(1), b]
    pts = np.einsum("nij,ni->nj", p[k], w)
    t = np.einsum("nij,ni->nj", np.asarray(uv).reshape(-1, 3, 2)[k], w)
    h, a = rgb.shape[:2]
    col = rgb[np.clip(((1 - t[:, 1]) * h).astype(int), 0, h - 1), np.clip((t[:, 0] * a).astype(int), 0, a - 1)].astype(np.float32)
    normal = cruz[k] / np.maximum(area[k], 1e-20)[:, None]
    notas = []
    orden = np.unique(np.linspace(0, len(cams) - 1, min(len(cams), 2 * vistas)).astype(int))
    for i in np.r_[orden[::2], orden[1::2]]:
        r = dibujar(v, caras, uv, rgb, cams[i], Minv, (pts, col, normal))
        if r is None:
            continue
        c = comparar(*r[:3])
        if c:
            notas.append(c)
        if len(notas) >= vistas:
            break
    if len(notas) < 4:
        return None
    detalle = float(np.median([x[0] for x in notas]))
    color = float(np.median([x[1] for x in notas]))
    cont = [x[2] for x in notas if x[2] is not None]
    contorno = float(np.median(cont)) if len(cont) >= 3 else None
    sube = lambda x, lo, hi: float(np.clip((x - lo) / (hi - lo), 0, 1))
    partes = [sube(detalle, .25, .78), sube(color, .40, .86), sube(contorno, .45, .92) if contorno is not None else .7]
    # Media geométrica: un fallo claro en una parte no se compensa con las otras.
    total = 100 * float(np.prod(np.maximum(partes, .02) ** np.array([.5, .2, .3])))
    return {"parecido": int(round(total)), "detalle": round(detalle, 2), "color": round(color, 2),
            "contorno": None if contorno is None else round(contorno, 2), "vistas": len(notas)}
