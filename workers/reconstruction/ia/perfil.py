"""Distingue el contorno principal de agujeros y restos próximos al borde."""
import numpy as np


def contorno(v, borde, radio):
    # Componentes de aristas abiertas: una isla pequeña no debe crear una pared.
    grupos = {}
    for k, (i, j) in enumerate(borde):
        grupos.setdefault(i, []).append(k)
        grupos.setdefault(j, []).append(k)
    vistos = set()
    candidatos = []
    for inicio in grupos:
        if inicio in vistos:
            continue
        pila, aristas, ids = [inicio], set(), []
        while pila:
            i = pila.pop()
            if i in vistos:
                continue
            vistos.add(i)
            ids.append(i)
            for k in grupos[i]:
                aristas.add(k)
                pila.extend(borde[k])
        if len(ids) < 12 or any(len(grupos[i]) != 2 for i in ids):
            continue
        x, z = v[ids, 0], v[ids, 2]
        r = np.hypot(x, z)
        ang = np.sort(np.arctan2(z, x))
        gap = np.diff(np.r_[ang, ang[0] + 2*np.pi]).max()
        if gap < np.pi/4 and np.median(r) >= .72*radio and r.min() > .58*radio:
            candidatos.append((np.median(r), sorted(aristas)))
    if not candidatos:
        return borde[:0]
    return borde[max(candidatos, key=lambda a: a[0])[1]]


def lateral(v, exterior, radio):
    """Prolonga hacia dentro solo la parte faltante sin desplazar el borde observado."""
    ids, inv = np.unique(exterior, return_inverse=True)
    links = inv.reshape(-1, 2)
    p = v[ids].copy()
    # No duplicar segmentos ya apoyados en la mesa.
    h = np.maximum(0., p[:, 1])
    if not np.any(h > 0):
        return v, np.empty((0,3), dtype=int)
    r = np.hypot(p[:, 0], p[:, 2])
    rebaje = np.minimum(.35*h, .045*radio)
    nuevos = [v]
    caras = []
    prev = ids.copy()
    offset = len(v)
    for avance, cierre in ((.32, .055), (.67, .24), (.90, .56), (1., 1.)):
        q = p.copy()
        q[:,1] = h*(1-avance)
        q[:,[0,2]] *= (1 - cierre*rebaje/np.maximum(r,1e-12))[:,None]
        activos = h > 0
        nxt = prev.copy()
        nxt[activos] = offset + np.arange(activos.sum())
        nuevos.append(q[activos])
        offset += activos.sum()
        i, j = links.T
        for tri in (np.c_[prev[j],prev[i],nxt[i]], np.c_[prev[j],nxt[i],nxt[j]]):
            caras.append(tri[(np.diff(np.sort(tri,axis=1),axis=1)>0).all(axis=1)])
        prev = nxt
    return np.vstack(nuevos), np.vstack(caras)
