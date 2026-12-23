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


def coordenadas_borde(xz, ajuste):
    """Coordenadas respecto a la vajilla, independientes del eje del recorte."""
    cx, cz, a, b, theta, n = ajuste
    c, s = np.cos(theta), np.sin(theta)
    x, z = (xz - [cx, cz]).T
    return (np.abs((c*x+s*z)/a)**n + np.abs((c*z-s*x)/b)**n)**(1/n)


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


def casco_vajilla(ajuste, alto, paso=160):
    """Carcasa cerrada con labio redondeado, panza y pie plano. Eje vertical +Y."""
    _,_,a,b,theta,n=ajuste
    t=np.arange(paso)*2*np.pi/paso
    x,z=np.cos(t),np.sin(t)
    norma=(abs(x)**n+abs(z)**n)**(1/n)
    x,z=x*a/norma,z*b/norma
    c,s=np.cos(theta),np.sin(theta)
    x,z=c*x-s*z,s*x+c*z
    perfil=[(.41,.29),(.68,.36),(.80,.54),(.93,.82),(.975,.954),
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
    return np.array(v),np.array(f)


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
