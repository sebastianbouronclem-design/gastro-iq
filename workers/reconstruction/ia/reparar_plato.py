"""Reparación conservadora antes de texturizar. Coordenadas del plato, +Y arriba."""
import numpy as np


def radio_sin_mesa(v, radio, ruido):
    """Exige un escalón circular y dos anillos de mesa antes de recortar."""
    if radio <= 0 or ruido <= 0:
        return radio
    r = np.hypot(v[:, 0], v[:, 2]) / radio
    sector = (np.arctan2(v[:, 2], v[:, 0]) * (12 / np.pi)).astype(float)
    sector = np.floor(sector).astype(int) % 24
    bandas = np.floor((r - .84) / .01).astype(int)
    # Cada sector aporta un voto, incluso si hay muchas más fotos desde un lado.
    estados = []
    for i in range(16):
        ids = np.flatnonzero(bandas == i)
        if len(ids) < 36:
            estados.append(None)
            continue
        s = sector[ids]
        alturas = [np.median(v[ids[s == k], 1]) for k in range(24)
                   if np.count_nonzero(s == k) >= 2]
        if len(alturas) < 18:
            estados.append(None)
            continue
        h = np.asarray(alturas)
        estados.append('mesa' if np.mean(abs(h) < .55 * ruido) >= .85
                       else 'plato' if np.mean(h > .85 * ruido) >= .80 else None)
    for i in range(14, 3, -1):
        if (estados[i-2:i] == ['plato'] * 2 and
                all(x == 'mesa' for x in estados[i:])):
            return radio * (.84 + .01 * i)
    return radio


def parches(v, caras, radio, ruido):
    """Solo lazos interiores simples, casi horizontales, pequeños y estrellados."""
    aristas = caras[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2)
    pares, inv, n = np.unique(np.sort(aristas, axis=1), axis=0,
                              return_inverse=True, return_counts=True)
    libres = aristas[n[inv.ravel()] == 1]
    destinos = {}
    entradas = {}
    for i, j in libres:
        destinos.setdefault(i, []).append(j)
        entradas[j] = entradas.get(j, 0) + 1
    dudosos = set(pares[n > 2].ravel())
    vistos, nuevos, triangulos = set(), [], []
    for inicio in destinos:
        if inicio in vistos:
            continue
        i, lazo = inicio, []
        while i not in vistos:
            vistos.add(i)
            if i in dudosos or entradas.get(i) != 1 or len(destinos.get(i, [])) != 1:
                break
            lazo.append(i)
            i = destinos[i][0]
        else:
            if i != inicio or not 3 <= len(lazo) <= 128:
                continue
            p = v[lazo]
            if (np.max(np.hypot(p[:, 0], p[:, 2])) >= .74 * radio or
                    np.linalg.norm(np.ptp(p, axis=0)) > .22 * radio or
                    np.ptp(p[:, 1]) > min(.025 * radio, 3 * ruido) or
                    p[:, 1].min() <= 0 or p[:, 1].max() > .15 * radio):
                continue
            centro = p.mean(axis=0)
            q = p[:, [0, 2]] - centro[[0, 2]]
            t = np.roll(q, -1, axis=0)
            cruz = q[:, 0] * t[:, 1] - q[:, 1] * t[:, 0]
            # El parche recorre la arista al revés. Su normal debe apuntar a +Y.
            if np.any(cruz <= 1e-10 * radio ** 2):
                continue
            if not np.isclose(np.arctan2(cruz, (q * t).sum(axis=1)).sum(), 2*np.pi):
                continue
            k = len(v) + len(nuevos)
            nuevos.append(centro)
            triangulos.extend((b, a, k) for a, b in zip(lazo, lazo[1:] + lazo[:1]))
    return np.asarray(nuevos).reshape(-1, 3), np.asarray(triangulos, dtype=int).reshape(-1, 3)
