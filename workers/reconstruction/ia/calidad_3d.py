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
