"""Reparación conservadora antes de texturizar. Coordenadas del plato, +Y arriba."""
from functools import lru_cache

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


def coordenadas_borde(xz, ajuste):
    """Coordenadas respecto a la vajilla, independientes del eje del recorte: 1 en el borde.
    Tras los seis números de la superelipse puede venir una tabla con la corrección por ángulo (formas libres)."""
    cx, cz, a, b, theta, n = ajuste[:6]
    c, s = np.cos(theta), np.sin(theta)
    x, z = (xz - [cx, cz]).T
    r = (np.abs((c*x+s*z)/a)**n + np.abs((c*z-s*x)/b)**n)**(1/n)
    return r / correccion(ajuste, x, z) if len(ajuste) > 6 else r


def por_angulo(tabla, ang):
    """Valor de una tabla repartida por la vuelta completa (centros de sector), con interpolación circular."""
    n = len(tabla)
    return np.interp(np.mod(ang, 2 * np.pi), (np.arange(-1, n + 1) + .5) * 2 * np.pi / n, np.r_[tabla[-1], tabla, tabla[0]])


def correccion(ajuste, x, z):
    return por_angulo(np.asarray(ajuste[6:]), np.arctan2(z, x))


def medidas(ajuste):
    """Largo y fondo en metros. En una forma libre, los del menor rectángulo que la contiene."""
    if len(ajuste) <= 6:
        return 2 * max(ajuste[2], ajuste[3]), 2 * min(ajuste[2], ajuste[3])
    p = punto_borde(ajuste, np.arange(360) * np.pi / 180)
    g = np.arange(90) * np.pi / 180
    w, h = np.ptp(p @ np.array([np.cos(g), np.sin(g)]), axis=0), np.ptp(p @ np.array([-np.sin(g), np.cos(g)]), axis=0)
    k = int(np.argmin(w * h))
    return float(max(w[k], h[k])), float(min(w[k], h[k]))


def detectar_vajilla(vertices):
    """Busca un labio elevado coherente, sin usar el color como criterio de corte."""
    from scipy.optimize import least_squares
    v = np.asarray(vertices)
    if len(v)<1500 or not np.isfinite(v).all():
        return None
    escala = max(np.ptp(v[:,0]),np.ptp(v[:,2]))
    if escala<=0 or np.ptp(v[:,1])>.8*escala:
        return None
    origen = (v.max(axis=0)+v.min(axis=0))/2
    origen[1]=v[:,1].min()
    p = (v-origen)/escala
    xy = p[:,[0,2]]
    y = p[:,1]
    # Las zonas planas de la mesa y los laterales reconstruidos varían en altura.
    suelo = np.percentile(y,12)
    altos = xy[y > suelo+.018]
    if len(altos)<900:
        return None
    lo,hi = np.percentile(altos,[.5,99.5],axis=0)
    centro = (lo+hi)/2
    if np.linalg.norm(centro)>.23 or (hi-lo).min()<.38:
        return None
    delta = altos-centro
    sector = np.floor(np.arctan2(delta[:,1],delta[:,0])*48/np.pi).astype(int)%96
    dist = np.linalg.norm(delta,axis=1)
    puntos = []
    for i in range(96):
        ids = np.flatnonzero(sector==i)
        if len(ids)>=5:
            k = ids[np.argsort(dist[ids])[int(.965*(len(ids)-1))]]
            puntos.append(altos[k])
    if len(puntos)<80:
        return None
    puntos=np.array(puntos)
    soluciones=[]
    for angulo in [0.,np.pi/4]:
        fit=least_squares(lambda a: coordenadas_borde(puntos,a)-1,
                          [*centro,*np.clip((hi-lo)/2,.20,.52),angulo,2.2],
                          bounds=([-.26,-.26,.18,.18,-np.pi,2],[.26,.26,.61,.61,np.pi,10]),
                          loss='soft_l1',f_scale=.012,max_nfev=70)
        soluciones.append(fit)
    mejor=min(soluciones,key=lambda f:f.cost)
    ajuste=mejor.x
    if not mejor.success or np.percentile(abs(mejor.fun),80)>.042:
        return None
    r=coordenadas_borde(xy,ajuste)
    # Exigir un borde de altura uniforme, visible desde casi toda la vuelta.
    anillo=(r>.91)&(r<1.01)&(y>suelo+.018)
    sec=np.floor(np.arctan2(xy[:,1]-ajuste[1],xy[:,0]-ajuste[0])*24/np.pi).astype(int)%48
    muestras=[np.percentile(y[anillo & (sec==i)],65) for i in range(48)
              if np.count_nonzero(anillo & (sec==i))>=3]
    if len(muestras)<40:
        return None
    altura=np.median(muestras)
    if not .028<altura<.22 or np.percentile(abs(np.array(muestras)-altura),80)>.018:
        return None
    # No recortar guarniciones que sobresalgan ni confundir una torre de comida con un plato.
    if np.count_nonzero((r>1.035)&(y>altura-.012))>.003*len(v):
        return None
    fuera=r>1.05
    if fuera.sum()<.025*len(v):
        # En un recorte limpio, exigir labio continuo y un apoyo inferior bien distribuido.
        apoyo=(r>.32)&(r<.97)&(y<=suelo+.005)&(y<altura-.024)
        if (len(muestras)<44 or len(np.unique(sec[apoyo]))<40 or
                np.percentile(abs(np.asarray(muestras)-altura),90)>.011 or
                np.percentile(abs(mejor.fun),90)>.029):
            return None
        # La mesa ya no domina el percentil 12. Estimar el suelo sin usar el mínimo aislado.
        suelo=np.percentile(y,.5)
    elif np.percentile(y[fuera],90)>altura-.016:
        return None
    if np.count_nonzero((r<.7)&(y>suelo+.008))<200:
        return None
    ajuste[:4]*=escala
    ajuste[:2]+=origen[[0,2]]
    return ajuste, r, altura*escala+origen[1], suelo*escala+origen[1]


ARRIBA_CASCO = [(.41, .29), (.68, .36), (.80, .54), (.93, .82), (.975, .954)]  # cara superior de la carcasa


def casco_vajilla(ajuste, alto, paso=160, visto=None):
    """Carcasa cerrada con labio redondeado, panza y pie plano. Eje vertical +Y.
    `visto`: puntos de la superficie fotografiada, con el plato en el origen. La carcasa queda siempre por debajo: solo
    tapa huecos, no asoma en manchas lisas entre el dibujo del plato."""
    _,_,a,b,theta,n=ajuste
    t=np.arange(paso)*2*np.pi/paso
    x,z=np.cos(t),np.sin(t)
    norma=(abs(x)**n+abs(z)**n)**(1/n)
    x,z=x*a/norma,z*b/norma
    c,s=np.cos(theta),np.sin(theta)
    x,z=c*x-s*z,s*x+c*z
    rb,hb=np.array(ARRIBA_CASCO).T
    finos=np.r_[np.arange(.08,.93,.05),.93,.975]
    perfil=[*zip(finos,np.interp(finos,rb,hb)),
            (.984,.971),(.99,.976),(.995,.97),(.999,.955),(1,.935),
            (1,.9),(.998,.867),(.991,.827),(.975,.784),(.88,.56),
            (.71,.255),(.57,.122),(.54,.032),(.52,0),(.465,0),(.45,.066)]
    v=[[0,.29*alto,0]]
    f=[]
    for k,(r,h) in enumerate(perfil):
        v.extend(np.c_[x*r,np.full(paso,h*alto),z*r])
        for i in range(paso):
            j=1+k*paso+i
            l=1+k*paso+(i+1)%paso
            if k==0:
                f.append([0,l,j])
            else:
                f.extend([[j-paso,l-paso,j],[j,l-paso,l]])
    for i in range(paso):
        f.append([len(v)-paso+i,len(v)-paso+(i+1)%paso,len(v)])
    v.append([0,.066*alto,0])
    v=np.array(v)
    if visto is not None and len(visto):
        from scipy.spatial import cKDTree
        plano=np.r_[0,0,ajuste[2:]]
        radio=(a+b)/2
        r=coordenadas_borde(visto[:,[0,2]],plano)
        cerca=r<.96
        q=visto[cerca]
        sobra=np.interp(r[cerca],rb,hb)*alto-q[:,1]  # cuánto quedaría la carcasa por encima de lo fotografiado
        arriba=np.arange(1+(len(finos)-1)*paso)
        baja=np.zeros(len(arriba))
        for i,ids in enumerate(cKDTree(q[:,[0,2]]).query_ball_point(v[arriba][:,[0,2]],.05*radio)):
            if ids:
                baja[i]=max(0,sobra[ids].max()+.006*radio)
        v[arriba,1]=np.maximum(v[arriba,1]-baja,np.minimum(.01*radio,v[arriba,1]))
        # La cara de abajo acompaña: nunca atraviesa la de arriba ni la mesa.
        n=len(finos)-1
        techo=v[1:1+n*paso,1].reshape(n,paso)
        for k in range(n,len(perfil)):
            if perfil[k][0]<.96 and k>len(finos):
                j=1+k*paso+np.arange(paso)
                tapa=np.array([np.interp(perfil[k][0],finos[:n],techo[:,i]) for i in range(paso)])
                v[j,1]=np.clip(np.minimum(v[j,1],tapa-.006*radio),0,None)
        v[-1,1]=min(v[-1,1],max(0,v[0,1]-.006*radio))
    return v,np.array(f)


def alisar_esmalte(v, caras, r, alto, uv, img, tono):
    """Atenúa ruido vertical en zonas de esmalte sin cambiar textura ni silueta."""
    if alto<=0 or not len(caras):
        return
    w,h=img.size
    ids=caras.ravel()
    coords=np.clip(uv.reshape(-1,2),0,1)
    # En costuras UV conservar el vértice si alguna cara tiene un tono diferente.
    rgb=np.asarray(img)[np.rint((1-coords[:,1])*(h-1)).astype(int),
                        np.rint(coords[:,0]*(w-1)).astype(int),:3]
    error=np.zeros(len(v))
    np.maximum.at(error,ids,np.max(abs(rgb.astype(float)-tono),axis=1))
    banda=(r>=.77)&(r<=.987)&(v[:,1]>.35*alto)&(v[:,1]<=1.08*alto)&(error<30)
    indices=np.unique(ids)
    indices=indices[banda[indices]]
    # La mediana se calcula sobre el propio perfil medido, no sobre el volumen del alimento.
    grupos=np.floor(r[indices]*160).astype(int)
    for k in np.unique(grupos):
        grupo=indices[grupos==k]
        if len(grupo)<12:
            continue
        alturas=v[grupo,1]
        delta=np.median(alturas)-alturas
        peso=.68*np.clip((30-error[grupo])/15,0,1)*np.clip((.1-abs(delta)/alto)/.045,0,1)
        v[grupo,1]+=peso*delta


# ---------------------------------------------------------------------------------------------
# Vajilla con tapete. En metros y con la mesa exacta en y = 0 se puede medir el contorno y el perfil
# del plato y rehacer su borde ANTES de texturizar: la forma queda limpia y el color, el filo y los
# dibujos siguen saliendo de las fotos.
# ---------------------------------------------------------------------------------------------

CORTE = .93          # fuera de aquí (fracción del radio) el borde medido sustituye a la malla
SECTORES = 256
LATERAL = [(1, .93), (.996, .88), (.975, .80), (.93, .68), (.86, .52), (.78, .35), (.70, .19), (.64, .07), (.61, 0)]
LATERAL_HONDO = [(1, .95), (.996, .90), (.985, .80), (.96, .62), (.92, .45), (.86, .28), (.78, .14), (.68, .04), (.60, 0)]


def ang_de(ajuste, rayo):
    """Ángulo propio de la vajilla (el que usa punto_borde) de cada dirección en planta."""
    return np.arctan2(rayo[:, 1], rayo[:, 0]) - ajuste[4]


def borde_por_sector(p, centro, radios, alto, ajuste=None):
    """Distancia al borde y altura de la cresta en cada sector: (ext, crestas, alto) o None si falta más de un 20 %.
    Con `ajuste` la distancia se mide siguiendo esa forma; sin él, en círculos (`radios` = 1)."""
    n = len(radios)
    d = p[:, [0, 2]] - centro
    s = (np.arctan2(d[:, 1], d[:, 0]) * n / (2 * np.pi)).astype(int) % n
    r = np.hypot(*d.T) if ajuste is None else coordenadas_borde(p[:, [0, 2]], ajuste) * radios[s]
    orden = np.lexsort((r, s))
    cortes = np.searchsorted(s[orden], np.arange(n + 1))
    ext, crestas = np.full(n, np.nan), np.full(n, np.nan)
    # El borde es la cresta exterior: en cada sector, el máximo de altura de los últimos milímetros.
    for k in range(n):
        i = orden[cortes[k]:cortes[k + 1]]
        if len(i) < 8:
            continue
        # El tejido que cuelga entre el borde y la mesa no cuenta: solo lo que está cerca de la cresta.
        j = i if alto is None else i[p[i, 1] > .72 * alto]
        if len(j) < 5:
            continue
        ext[k] = np.percentile(r[j], 98.5)
        borde = p[j[r[j] > ext[k] - .008], 1]
        crestas[k] = np.percentile(borde, 97 if np.ptp(borde) > .004 else 85)  # pared de bol o ala plana
    if np.isfinite(ext).sum() < .8 * n:
        return None
    return ext, crestas, float(np.nanmedian(crestas))


def forma_regular(puntos):
    """Círculo, óvalo o rectángulo redondeado que mejor sigue el borde: (error, ajuste, nombre, distancias)."""
    from scipy.optimize import least_squares
    lo, hi = np.percentile(puntos, 3, axis=0), np.percentile(puntos, 97, axis=0)
    centro, semi = (lo + hi) / 2, (hi - lo) / 2
    mejor = None
    # Primero lo sencillo: círculo; solo se acepta una forma con más parámetros si encaja claramente mejor.
    for grado in ("círculo", "óvalo", "rectángulo"):
        for giro in ([0.] if grado == "círculo" else [0., np.pi / 4]):
            if grado == "círculo":
                def f(q): return np.hypot(*(puntos - q[:2]).T) - q[2]
                x0, lim = [*centro, semi.mean()], ([-.2, -.2, .03], [.2, .2, .3])
            else:
                nn = 2. if grado == "óvalo" else 4.

                def f(q):
                    a = np.r_[q[:5], q[5] if grado == "rectángulo" else 2.]
                    return (coordenadas_borde(puntos, a) - 1) * (a[2] + a[3]) / 2
                x0 = [*centro, *np.clip(semi, .031, .29), giro] + ([nn] if grado == "rectángulo" else [])
                lim = ([-.2, -.2, .03, .03, -np.pi] + ([2.] if len(x0) > 5 else []), [.2, .2, .3, .3, np.pi] + ([12.] if len(x0) > 5 else []))
            fit = least_squares(f, x0, bounds=lim, loss="soft_l1", f_scale=.0015, max_nfev=80)
            e = float(np.percentile(np.abs(fit.fun), 80))
            if mejor is None or e < .6 * mejor[0] - .0003:
                q = fit.x
                mejor = (e, np.array([q[0], q[1], q[2], q[2], 0., 2.]) if grado == "círculo" else np.r_[q[:5], q[5] if len(q) > 5 else 2.], grado, fit.fun)
        if mejor[0] < .0012:
            break
    return mejor


def contorno_exacto(p, radio_max, alto_min=.004):
    """Contorno (superelipse) y altura del borde en metros, o None si no es una vajilla regular.
    `p`: puntos de la superficie en el marco del tapete."""
    p = p[(p[:, 1] > alto_min) & (np.hypot(p[:, 0], p[:, 2]) < radio_max)]
    if len(p) < 2000:
        return None
    lo, hi = np.percentile(p[:, [0, 2]], [.5, 99.5], axis=0)
    centro, n, alto = (lo + hi) / 2, 128, None
    ang = (np.arange(n) + .5) * 2 * np.pi / n
    rayo = np.c_[np.cos(ang), np.sin(ang)]
    for _ in range(3):
        medida = borde_por_sector(p, centro, np.ones(n), alto)
        if medida is None:
            return None
        ext, crestas, alto = medida
        puntos = centro + rayo * ext[:, None]
        centro = np.nanmean([np.nanpercentile(puntos, 3, axis=0), np.nanpercentile(puntos, 97, axis=0)], axis=0)
    puntos = puntos[np.isfinite(ext)]
    mejor = forma_regular(puntos)
    # En un lado recto visto de refilón, el punto más lejano de cada sector no está en su centro: se vuelve a medir
    # siguiendo la forma encontrada. En un círculo no cambia nada.
    for _ in range(2 if mejor[2] != "círculo" or np.percentile(np.abs(mejor[3]), 95) > .002 else 0):
        ajuste = mejor[1]
        medida = borde_por_sector(p, ajuste[:2], np.hypot(*punto_borde(ajuste, ang_de(ajuste, rayo)).T), alto, ajuste)
        if medida is None:
            return None
        ext, crestas, alto = medida
        puntos = (ajuste[:2] + rayo * ext[:, None])[np.isfinite(ext)]
        mejor = forma_regular(puntos)
    ok = np.isfinite(ext)
    crestas = crestas[ok]
    error, ajuste, forma, resto = mejor
    # Plato hecho a mano, triangular, de esquinas vivas…: se sigue su contorno real en vez de forzar una forma regular.
    lejos = float(np.percentile(np.abs(resto), 95))
    if lejos > .002:
        libre = contorno_libre(puntos, ajuste)
        if libre is not None and libre[0] < .7 * lejos:
            medida = borde_por_sector(p, ajuste[:2], np.hypot(*punto_borde(libre[2], ang_de(ajuste, rayo)).T), alto, libre[2])
            if medida is not None:  # segunda medida, ya siguiendo ese contorno
                visto = np.isfinite(medida[0])
                fino = contorno_libre((ajuste[:2] + rayo * medida[0][:, None])[visto], ajuste)
                if fino is not None:
                    libre, ok, crestas, alto = fino, visto, medida[1][visto], medida[2]
            error, ajuste, forma = libre[1], libre[2], "irregular"
    desnivel = float(np.percentile(np.abs(crestas - alto), 75))
    if error > .0035 or desnivel > .0045 or alto < .006:
        return None
    return {"ajuste": ajuste, "alto": alto, "error": error, "desnivel": desnivel, "forma": forma, "cobertura": float(ok.mean())}


def contorno_libre(puntos, ajuste, n=128):
    """Corrige la superelipse con lo que se aparta de ella en cada dirección: (error al 95 %, error al 80 %, ajuste) o
    None. Un plato es casi convexo; si el contorno tiene entrantes, es comida que tapa el borde."""
    from scipy.ndimage import gaussian_filter1d, median_filter
    from scipy.spatial import ConvexHull
    d = puntos - ajuste[:2]
    ang, k = np.arctan2(d[:, 1], d[:, 0]), coordenadas_borde(puntos, ajuste)
    o = np.argsort(ang)
    a, q = ang[o], k[o]
    sector = (np.arange(n) + .5) * 2 * np.pi / n
    tabla = np.interp(np.mod(sector + np.pi, 2 * np.pi) - np.pi, np.r_[a[-1] - 2 * np.pi, a, a[0] + 2 * np.pi], np.r_[q[-1], q, q[0]])
    tabla = gaussian_filter1d(median_filter(tabla, 3, mode="wrap"), .8, mode="wrap")
    if not (.55 < tabla.min() and tabla.max() < 1.6):
        return None
    nuevo = np.r_[ajuste[:6], tabla]
    p = punto_borde(nuevo, np.arange(720) * np.pi / 360)
    q = np.roll(p, -1, axis=0)
    if abs(np.sum(p[:, 0] * q[:, 1] - q[:, 0] * p[:, 1])) / 2 < .97 * ConvexHull(p).volume:
        return None
    e = np.abs(coordenadas_borde(puntos, nuevo) - 1) * np.hypot(*d.T)
    return float(np.percentile(e, 95)), float(np.percentile(e, 80)), nuevo


def perfil_superior(p, ajuste, alto, biblioteca=None):
    """Altura de la cara superior según el radio (0…1), solo donde el anillo es realmente plato.
    Devuelve (radios, alturas, fiable por anillo)."""
    r = coordenadas_anillo(p[:, [0, 2]], ajuste)
    d = p[:, [0, 2]] - ajuste[:2]
    s = (np.arctan2(d[:, 1], d[:, 0]) * 24 / np.pi).astype(int) % 48
    centros = np.r_[np.arange(.02, .90, .02), np.arange(.90, 1.0, .01)]
    alturas, fiable = np.full(len(centros), np.nan), np.zeros(len(centros), bool)
    for k, c in enumerate(centros):
        ancho = .012 if c < .9 else .006
        sel = (np.abs(r - c) < ancho) & (p[:, 1] > .0015)
        if sel.sum() < 40:
            continue
        por = np.array([np.median(p[sel & (s == j), 1]) if np.count_nonzero(sel & (s == j)) > 1 else np.nan for j in range(48)])
        por = por[np.isfinite(por)]
        if len(por) < 20:
            continue
        # Lo que hay encima (comida, salsa) solo sube: el plato es el nivel bajo y repetido.
        base = np.percentile(por, 35)
        cerca = np.abs(por - base) < .0016
        if cerca.mean() >= (.45 if c > .5 else .6):
            alturas[k], fiable[k] = np.median(por[cerca]), True
    # Del borde hacia dentro un plato baja: un anillo que vuelve a subir es comida centrada, no vajilla.
    nivel = np.inf
    for k in range(len(centros) - 1, -1, -1):
        if fiable[k] and alturas[k] > nivel + .0012:
            fiable[k] = False
        elif fiable[k]:
            nivel = min(nivel, alturas[k])
    if fiable.sum() < 4 or not fiable[centros > .8].any():
        return None
    x, y = centros[fiable], alturas[fiable]
    # Quitar escalones sueltos con una mediana de tres y suavizar lo justo.
    if len(y) > 4:
        y = np.r_[y[0], np.median(np.c_[y[:-2], y[1:-1], y[2:]], axis=1), y[-1]]
        y = np.r_[y[0], .25 * y[:-2] + .5 * y[1:-1] + .25 * y[2:], y[-1]]
    if biblioteca:  # un plato ya medido otras veces completa lo que esta vez no se vio
        q = np.array(biblioteca, float)
        falta = q[~np.isin(np.round(q[:, 0], 2), np.round(x, 2))]
        falta = falta[(falta[:, 0] >= .5) & (falta[:, 0] <= .99)]
        x, y = np.r_[x, falta[:, 0]], np.r_[y, falta[:, 1] * alto]
        o = np.argsort(x)
        x, y = x[o], y[o]
    return x, np.minimum(y, alto * 1.02), fiable


def punto_borde(ajuste, ang):
    """Vector del centro al contorno en la dirección `ang` (ángulo del parámetro)."""
    _, _, a, b, theta, n = ajuste[:6]
    x, z = np.cos(ang), np.sin(ang)
    k = (np.abs(x / a) ** n + np.abs(z / b) ** n) ** (-1 / n)
    x, z = x * k, z * k
    c, s = np.cos(theta), np.sin(theta)
    p = np.c_[c * x - s * z, s * x + c * z]
    return p * correccion(ajuste, *p.T)[:, None] if len(ajuste) > 6 else p


@lru_cache(maxsize=8)
def tabla_anillos(ajuste, pasos=80):
    """En un plato alargado el ala tiene el mismo ancho por los cuatro lados: sus anillos son paralelos al borde, no
    copias reducidas del contorno. Devuelve (radios, tabla ángulo × radio) para pasar de una cosa a la otra, o None si
    el plato es casi tan ancho como largo y ambas coinciden."""
    from scipy.spatial import cKDTree
    ajuste = np.array(ajuste)
    largo, fondo = medidas(ajuste)
    if largo < 1.08 * fondo:
        return None
    borde = cKDTree(punto_borde(ajuste, np.arange(6000) * np.pi / 3000))
    rayo = punto_borde(ajuste, np.arange(SECTORES) * 2 * np.pi / SECTORES)
    radios = np.r_[np.linspace(0, 1, pasos), np.linspace(1, 1.6, 25)[1:]]
    d = borde.query((rayo[:, None] * radios[None, :, None]).reshape(-1, 2))[0].reshape(SECTORES, -1)
    d[:, pasos - 1] = 0
    c = 1 - np.where(radios <= 1, d, -d) / d[:, :pasos].max()
    # Una pizca de radio hace la tabla estrictamente creciente también en el eje central.
    return radios, .97 * np.maximum.accumulate(c, axis=1) + .03 * radios


def coordenadas_anillo(xz, ajuste):
    """Como coordenadas_borde (0 en el centro, 1 en el borde), con anillos paralelos al borde."""
    r = coordenadas_borde(xz, ajuste)
    tabla = tabla_anillos(tuple(map(float, ajuste)))
    if tabla is None:
        return r
    radios, c = tabla
    x, z = (xz - ajuste[:2]).T
    u = np.mod(np.arctan2(z, x) - ajuste[4], 2 * np.pi) * SECTORES / (2 * np.pi)
    i, w = u.astype(int) % SECTORES, u - np.floor(u)
    k = np.clip(np.searchsorted(radios, r, side="right") - 1, 0, len(radios) - 2)
    t = (r - radios[k]) / (radios[k + 1] - radios[k])  # más allá de la tabla sigue en línea recta
    a, b = ((1 - t) * c[q, k] + t * c[q, k + 1] for q in (i, (i + 1) % SECTORES))
    return (1 - w) * a + w * b


def radio_anillo(ajuste, q, sectores):
    """Fracción del contorno a la que queda el anillo `q` en cada sector."""
    tabla = tabla_anillos(tuple(map(float, ajuste)))
    if tabla is None:
        return np.full(sectores, q)
    radios, c = tabla
    propio = np.array([np.interp(q, fila, radios) for fila in c])
    return np.interp(np.arange(sectores) * SECTORES / sectores, np.arange(SECTORES + 1), np.r_[propio, propio[0]])


def superficie_anillos(ajuste, perfil, sectores=SECTORES):
    """Malla de revolución (superelipse) por una lista de (radio, altura). Sentido: la primera cara mira
    hacia arriba cuando el perfil va de dentro hacia fuera."""
    ang = np.arange(sectores) * 2 * np.pi / sectores
    rayo = punto_borde(ajuste, ang)
    v = np.concatenate([np.c_[ajuste[0] + rayo[:, 0] * r, np.full(sectores, h), ajuste[1] + rayo[:, 1] * r]
                        for r, h in ((radio_anillo(ajuste, q, sectores), h) for q, h in perfil)])
    i = np.arange(sectores)
    j = (i + 1) % sectores
    f = np.concatenate([np.r_[np.c_[k * sectores + i, k * sectores + j, (k + 1) * sectores + i],
                              np.c_[k * sectores + j, (k + 1) * sectores + j, (k + 1) * sectores + i]] for k in range(len(perfil) - 1)])
    return v, f


def rehacer_vajilla(v, caras, vajilla, direcciones=None, biblioteca=None):
    """Sustituye el borde y el lateral por la forma medida y asienta la superficie del plato.
    Devuelve (vértices, caras para texturizar, vértices y caras ocultos, resumen) o None.
    `direcciones`: vectores unitarios del plato hacia cada cámara, para saber qué parte del lateral se vio."""
    ajuste, alto = vajilla["ajuste"], vajilla["alto"]
    perfil = perfil_superior(v, ajuste, alto, (biblioteca or {}).get("arriba"))
    if perfil is None:
        return None
    x, y, fiable = perfil
    r = coordenadas_anillo(v[:, [0, 2]], ajuste)
    v = v.copy()
    objetivo = np.interp(r, x, y)
    # 1. Asentar: lo que está a menos de ~2 mm del plato medido, en anillos fiables, es plato.
    delta = objetivo - v[:, 1]
    zona = np.interp(r, [x[0] - .03, x[0], .5, 1.0, 1.01], [0, .5, .8, 1, 1]) * (r >= x[0] - .03)
    huecos = np.interp(r, x, np.r_[np.diff(x), 0.])  # entre anillos fiables muy separados no se toca nada
    peso = np.clip((.0042 - np.abs(delta)) / .0022, 0, 1) * zona * (huecos < .07)
    cerca_corte = np.clip((r - (CORTE - .06)) / .05, 0, 1)
    peso = np.maximum(peso, cerca_corte * np.clip((.005 - np.abs(delta)) / .0015, 0, 1))
    v[:, 1] += peso * delta
    sobre = v[:, 1] - objetivo
    # 2. Fuera del corte solo se conserva la comida: lo que sobresale claramente del borde medido.
    rc = r[caras]
    comida = comida_fuera(caras, sobre, rc)
    dentro = (rc <= CORTE).all(1) & (v[caras, 1] > objetivo[caras] - .003).any(1)
    fuera_plato = comida & (rc > 1.0).any(1) & (v[caras, 1].min(1) < .5 * alto)  # tejido que cuelga hasta la mesa
    quedan = sin_restos(v, caras, dentro | (comida & ~fuera_plato))
    # Franja de comida en el corte: que no queden dientes entre lo que se queda y lo que se va.
    f1 = caras[quedan]
    # 3. Borde medido, labio y lateral.
    h = lambda q: float(np.interp(q, x, y))
    interior = CORTE - .025
    labio = float(np.clip(alto - h(.985), -.001, .004))
    arriba = [(interior, h(interior) - .0004), (CORTE, h(CORTE)), *[(q, h(q)) for q in (.95, .965, .975)],
              (.985, max(h(.985), alto - .0012)), (.992, alto - .0001 + min(labio, 0)), (.997, alto - .0006)]
    hondo = np.clip((alto / (medidas(ajuste)[1] / 2) - .22) / .25, 0, 1)
    lat = (biblioteca or {}).get("lateral")
    lat = np.array(lat, float) if lat else np.array(LATERAL) * (1 - hondo) + np.array(LATERAL_HONDO) * hondo
    # El lateral nunca puede atravesar la cara superior: 3 mm de grosor como mínimo donde esta se conoce.
    lateral = [(q, float(np.clip(k * alto, 0, max(0., h(q) - .003 if q < .97 else alto)))) for q, k in lat]
    v2, f2 = superficie_anillos(ajuste, arriba + lateral)
    # 4. Piso limpio bajo los agujeros de la malla (zonas blancas y brillantes sin puntos).
    v3, f3 = piso(v, f1, ajuste, x, y)
    # 5. Qué parte del lateral vio alguna cámara: el resto se pinta del tono de la vajilla.
    tri = v2[f2]
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-20)
    paso = len(arriba) - 1
    anillo = (np.arange(len(f2)) // (2 * SECTORES))
    if direcciones is not None and len(direcciones):
        vistas = (n @ np.asarray(direcciones).T > .35).sum(1)
        visto = np.array([np.percentile(vistas[anillo == k], 20) >= max(3, .07 * len(direcciones)) for k in range(anillo.max() + 1)])
    else:
        visto = np.arange(anillo.max() + 1) < paso + 2
    visto[:paso] = True
    visto = np.logical_and.accumulate(visto)
    ver = visto[anillo]
    usados = np.unique(f1)
    mapa = np.full(len(v), -1)
    mapa[usados] = np.arange(len(usados))
    textura_v = np.vstack([v[usados], v2, v3])
    textura_f = np.vstack([mapa[f1], f2[ver] + len(usados), f3 + len(usados) + len(v2)])
    pie = [lateral[-1], (.0001, lateral[-1][1])]
    v4, f4 = superficie_anillos(ajuste, pie)
    oculto_v = np.vstack([v2, v4])
    oculto_f = np.vstack([f2[~ver], f4 + len(v2)])
    largo, fondo = medidas(ajuste)
    resumen = {"widthCm": round(100 * float(largo), 1), "depthCm": round(100 * float(fondo), 1),
               "heightCm": round(100 * alto, 2), "n": round(float(ajuste[5]), 2), "cobertura": round(float(fiable.mean()), 2),
               "arriba": [[round(float(a), 3), round(float(b / alto), 3)] for a, b in zip(x, y)][-80:],
               "lateral": [[round(float(a), 3), round(float(b / alto), 3)] for a, b in lateral]}
    return textura_v, textura_f, oculto_v, oculto_f, resumen


def comida_fuera(caras, sobre, rc):
    """Comida que pisa o desborda el borde: sobresale con claridad y se conserva hasta donde toca el plato."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    baja = (sobre[caras] > .0004).any(1) & (sobre[caras] > -.003).all(1) & (rc > CORTE).any(1)
    if not baja.any():
        return baja
    f = caras[baja]
    a = np.r_[f[:, 0], f[:, 1]]
    b = np.r_[f[:, 1], f[:, 2]]
    _, grupo = connected_components(coo_matrix((np.ones(len(a), bool), (a, b)), shape=(len(sobre),) * 2), directed=False)
    altos = np.bincount(grupo[f[:, 0]], weights=(sobre[f] > .0045).all(1), minlength=grupo.max() + 1)
    todos = np.bincount(grupo[f[:, 0]], minlength=grupo.max() + 1)
    vale = (altos >= 40) & (altos > .12 * todos)
    baja[np.flatnonzero(baja)[~vale[grupo[f[:, 0]]]]] = False
    return baja


def sin_restos(v, caras, mascara):
    """Quita las migas de malla que quedan sueltas tras el corte."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    ids = np.flatnonzero(mascara)
    f = caras[ids]
    if not len(f):
        return mascara
    a, b = np.r_[f[:, 0], f[:, 1]], np.r_[f[:, 1], f[:, 2]]
    _, grupo = connected_components(coo_matrix((np.ones(len(a), bool), (a, b)), shape=(len(v),) * 2), directed=False)
    p = v[f]
    area = np.bincount(grupo[f[:, 0]], weights=np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) / 2)
    out = np.zeros(len(caras), bool)
    out[ids[area[grupo[f[:, 0]]] > .004 * area.sum()]] = True
    return out


def piso(v, caras, ajuste, x, y, paso=.0035):
    """Trozos de plato limpio solo donde la malla tiene agujeros, medio milímetro por debajo."""
    vacio = np.empty((0, 3)), np.empty((0, 3), int)
    desde, hasta = float(x[0]), CORTE + .005
    a = medidas(ajuste)[1] / 2
    nr, ns = int((hasta - 0) * a / paso), SECTORES
    c = v[caras].mean(1)
    pts = np.vstack([c, v[np.unique(caras)]])
    r = coordenadas_anillo(pts[:, [0, 2]], ajuste)
    dx = pts[:, [0, 2]] - ajuste[:2]
    co, si = np.cos(ajuste[4]), np.sin(ajuste[4])
    ang = np.arctan2(-si * dx[:, 0] + co * dx[:, 1], co * dx[:, 0] + si * dx[:, 1])
    i, j = (r / hasta * nr).astype(int), (ang * ns / (2 * np.pi)).astype(int) % ns
    lleno = np.zeros((nr, ns), bool)
    ok = i < nr
    lleno[i[ok], j[ok]] = True
    from scipy.ndimage import binary_closing, binary_dilation, binary_opening
    ancho = np.tile(lleno, (1, 3))
    # Huecos de verdad, no celdas sin vértices por ser una zona de triángulos grandes.
    hueco = binary_opening(~binary_closing(ancho, np.ones((3, 3)), border_value=1), np.ones((2, 2)))
    hueco = binary_dilation(hueco, np.ones((3, 3)))[:, ns:2 * ns]
    radios = np.arange(nr + 1) / nr * hasta
    hueco &= (radios[:-1] >= desde - 1e-9)[:, None]
    if not hueco.any():
        return vacio
    malla, _ = superficie_anillos(ajuste, [(max(q, 1e-4), float(np.interp(q, x, y)) - .0006) for q in radios])
    ii, jj = np.nonzero(hueco)
    k = (jj + 1) % ns
    f = np.vstack([np.c_[ii * ns + jj, ii * ns + k, (ii + 1) * ns + jj], np.c_[ii * ns + k, (ii + 1) * ns + k, (ii + 1) * ns + jj]])
    usados, inv = np.unique(f, return_inverse=True)
    return malla[usados], inv.reshape(-1, 3)
