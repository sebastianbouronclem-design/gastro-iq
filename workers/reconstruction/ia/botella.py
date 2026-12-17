"""Perfil de revolución para botellas redondas verticales, antes de texturizar."""
import numpy as np


def perfil_botella(p, centro, margen, proporcion, niveles=96):
    # p ya está en el marco de la mesa, en unidades de fotogrametría.
    if not 1.4 <= proporcion <= 9:
        raise ValueError("Comprueba la altura y el diámetro de la botella.")
    pts = p[p[:, 1] > 2*margen]
    if len(pts) < 500:
        raise ValueError("Faltan puntos de la botella sobre la mesa.")
    centro = np.asarray(centro, dtype=float)
    xy = pts[:, [0, 2]]
    y = pts[:, 1]
    d = np.linalg.norm(xy-centro, axis=1)
    # Acotar la búsqueda al objeto central y excluir el mobiliario del fondo.
    inicial = np.percentile(d, 18)
    zona = d < 3*inicial
    if zona.sum() < 500:
        raise ValueError("No se distingue el cuerpo de la botella.")
    h = np.percentile(y[zona], 99.5)
    radio = h/(2*proporcion)
    if radio < 3*margen:
        raise ValueError("No se distingue el diámetro. Acerca la cámara.")
    # Ajuste circular robusto solo en la parte baja, sin el tapón ni los hombros.
    for _ in range(5):
        d = np.linalg.norm(xy-centro, axis=1)
        mask = (y > .09*h) & (y < .43*h) & (d < 1.7*radio)
        if mask.sum() < 100:
            raise ValueError("Faltan vistas del cuerpo de la botella.")
        r = np.median(d[mask])
        mask &= np.abs(d-r) < .45*radio
        delta = xy[mask]-centro
        if len(delta) < 80:
            raise ValueError("La base no parece circular.")
        A = np.c_[2*delta, np.ones(len(delta))]
        centro = centro + np.linalg.lstsq(A, d[mask]**2, rcond=None)[0][:2]
    d = np.linalg.norm(xy-centro, axis=1)
    h = np.percentile(y[d < 1.22*radio], 99.7)
    radio = h/(2*proporcion)
    good = (d < 1.26*radio) & (d > .12*radio)
    bins = np.floor(y/h*niveles).astype(int)
    ang = np.arctan2(xy[:, 1]-centro[1], xy[:, 0]-centro[0])
    sectores = np.floor((ang+np.pi)*12/(2*np.pi)).astype(int) % 12
    radios = np.full(niveles, np.nan)
    for i in range(niveles):
        sel = good & (bins == i)
        # Una cara con más puntos no debe pesar más que el lado opuesto.
        muestras = [np.median(d[sel & (sectores == j)]) for j in np.unique(sectores[sel])]
        if len(muestras) >= 6:
            # En el cuello los huecos de los reflejos suelen hundir la superficie.
            radios[i] = np.percentile(muestras, 70 if .48 < i/niveles < .84 else 50)
    idx = np.flatnonzero(np.isfinite(radios))
    if (len(idx) < .68*niveles or idx[0] > .1*niveles or idx[-1] < .93*niveles
            or np.max(np.diff(idx)) > .13*niveles):
        raise ValueError("Faltan vistas del cuello, el cuerpo o la base. Repite con luz difusa.")
    serie = np.interp(np.arange(niveles+1)-.5, idx, radios[idx])
    suave = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(serie, 2, mode='edge'), 5), axis=1)
    suave = np.convolve(np.pad(suave, 1, mode='edge'), [.2,.6,.2], mode='valid')
    # Suavizar los hombros sin difuminar la unión con el tapón.
    a,b = int(.46*niveles), int(.81*niveles)
    kernel = np.hanning(17)
    blend = np.minimum(1, np.minimum(np.arange(b-a), np.arange(b-a)[::-1])/5)
    suave[a:b] += blend*(np.convolve(suave, kernel/kernel.sum(), mode='same')[a:b]-suave[a:b])
    # La última sección incluye puntos de la cara plana del tapón.
    suave[-2:] = [suave[-3], .98*suave[-3]]
    if not .8 < np.median(suave[niveles//8:niveles//3])/radio < 1.16:
        raise ValueError("El perfil no coincide con las medidas. Revisa el diámetro y la altura.")
    return centro, h, suave * (radio/suave.max())


def superficie(h, radios, lados=128):
    # Anillos en orden ascendente y tapas cerradas con normales hacia el exterior.
    theta = np.arange(lados)*2*np.pi/lados
    r = np.asarray(radios)[:, None]
    y = np.linspace(0, h, len(r))[:, None]
    v = np.stack(np.broadcast_arrays(r*np.cos(theta), y, r*np.sin(theta)), axis=-1).reshape(-1, 3)
    n = len(v)
    i = np.arange(n-lados)
    j = i-i%lados+(i+1)%lados
    a = np.arange(lados)
    b = (a+1)%lados
    f = np.vstack([np.c_[i,i+lados,j], np.c_[j,i+lados,j+lados],
                   np.c_[a,b,np.full(lados,n)], np.c_[b+n-lados,a+n-lados,np.full(lados,n+1)]])
    return np.vstack([v, [0,0,0], [0,h,0]]), f
