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
        # Una vista frontal densa no debe arrastrar el eje hacia un reflejo.
        sector = np.floor(np.arctan2(delta[:,1], delta[:,0])*12/np.pi).astype(int) % 24
        error = d[mask]-r
        escala = max(.015*radio, 1.4826*np.median(np.abs(error)))
        peso = 1/(1+(error/(2.5*escala))**2)
        w = np.sqrt(peso/np.bincount(sector)[sector])
        A = np.c_[2*delta, np.ones(len(delta))]
        centro = centro + np.linalg.lstsq(A*w[:,None], d[mask]**2*w, rcond=None)[0][:2]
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
    return centro, h, afinar_perfil(suave * (radio/suave.max()))


def superficie(h, radios, lados=128, adaptativa=False):
    # Anillos en orden ascendente y tapas cerradas con normales hacia el exterior.
    theta = np.arange(lados)*2*np.pi/lados
    r = np.asarray(radios)[:, None]
    y = np.linspace(0, h, len(r))[:, None]
    if adaptativa:
        idx = anillos(radios)
        r, y = r[idx], y[idx]
    v = np.stack(np.broadcast_arrays(r*np.cos(theta), y, r*np.sin(theta)), axis=-1).reshape(-1, 3)
    n = len(v)
    i = np.arange(n-lados)
    j = i-i%lados+(i+1)%lados
    a = np.arange(lados)
    b = (a+1)%lados
    f = np.vstack([np.c_[i,i+lados,j], np.c_[j,i+lados,j+lados],
                   np.c_[a,b,np.full(lados,n)], np.c_[b+n-lados,a+n-lados,np.full(lados,n+1)]])
    return np.vstack([v, [0,0,0], [0,h,0]]), f


def afinar_perfil(radios):
    """Reduce ondulaciones de la captura conservando cambios de sección y diámetro."""
    r = np.array(radios, dtype=float)
    peak = r.max()
    n = len(r)
    # Filtro bilateral en altura. Las discontinuidades no se promedian con el cuerpo.
    w = np.lib.stride_tricks.sliding_window_view(np.pad(r, 4, mode="edge"), 9)
    pesos = np.exp(-.5*((np.arange(-4, 5)/2.4)**2 + ((w-r[:, None])/(.036*peak))**2))
    limpio = (w*pesos).sum(axis=1)/pesos.sum(axis=1)
    # Detectar el escalón del tapón, sin imponerlo a los envases lisos.
    lo, hi = int(n*.78), n-5
    if hi > lo:
        salto = r[lo+2:hi+2]-r[lo-2:hi-2]
        k = lo+int(np.argmax(salto))
        tapa = np.median(r[k+2:-1])
        if salto.max() > .044*peak and np.ptp(r[k+2:-1]) < .15*tapa:
            cuello = np.median(r[k-4:k-1])
            limpio[k-1:k+2] = [cuello, cuello*.8+tapa*.2, tapa]
            limpio[k+2:-1] = .84*tapa + .16*r[k+2:-1]
            limpio[-1] = .973*tapa
    limpio[0] = min(limpio[0], .975*limpio[1])
    return limpio*(peak/limpio.max())


def detalle_textura(img):
    """Contraste local limitado a luminancia. Evita amplificar ruido y brillos saturados."""
    from PIL import Image, ImageFilter
    src = img.convert("RGB")
    out = src.copy()
    sigma = min(3.5, max(1.0, max(src.size)/1152))
    # Solape para evitar cortes y limitar memoria al tratar atlas grandes.
    for start in range(0, src.height, 256):
        end = min(start+256, src.height)
        y = max(0, start-18)
        crop = src.crop((0, y, src.width, min(end+18, src.height)))
        gray = crop.convert("L")
        lum = np.asarray(gray, dtype=np.float32)
        diff = lum - np.asarray(gray.filter(ImageFilter.GaussianBlur(sigma)))
        boost = np.sign(diff)*np.clip((np.abs(diff)-2)*.85, 0, 11)
        boost *= np.clip(np.minimum(lum, 255-lum)/35, 0, 1)
        rgb = np.asarray(crop, dtype=np.float32)
        # Comprimir destellos puntuales neutros sin oscurecer papel blanco uniforme.
        local = np.asarray(gray.filter(ImageFilter.GaussianBlur(sigma*1.8)), dtype=np.float32)
        neutro = np.clip(1-np.ptp(rgb,axis=2)/28,0,1)
        # Reducir el realce de grano acromático sin borrar el detalle de los bordes.
        boost *= 1 - .55*neutro*np.clip((10-np.abs(diff))/7,0,1)
        destello = np.clip((lum-220)/30,0,1)*np.clip((lum-local-14)/36,0,1)*neutro
        # Exigir caída a ambos lados para preservar bordes blancos y etiquetas.
        pad = np.pad(lum,2,mode="edge")
        vecinos = np.minimum(np.maximum(pad[2:-2,:-4],pad[2:-2,4:]),
                             np.maximum(pad[:-4,2:-2],pad[4:,2:-2]))
        destello *= np.clip((lum-vecinos-15)/40,0,1)
        rgb += (boost*(1-destello)-destello*10)[..., None]
        out.paste(Image.fromarray(np.rint(np.clip(rgb[start-y:end-y], 0, 255)).astype('uint8')), (0, start))
    return out


def normales_botella(v, f):
    """Promedia normales por posición incluso en las costuras UV. Mantiene planas las tapas."""
    a,b,c = v[f].transpose(1,0,2)
    cruz = np.cross(b-a, c-a)
    cruz /= np.maximum(np.linalg.norm(cruz,axis=1,keepdims=True), 1e-20)
    _, ids = np.unique(v, axis=0, return_inverse=True)
    indices = ids.reshape(-1)[f]
    tapa = np.abs(cruz[:,1]) > .9995
    acumulado = np.zeros_like(v, dtype=float)
    for col in range(3):
        np.add.at(acumulado, indices[~tapa,col], cruz[~tapa])
    norm = acumulado[indices]
    norm[tapa] = cruz[tapa,None,:]
    norm /= np.maximum(np.linalg.norm(norm,axis=2,keepdims=True), 1e-20)
    return norm.reshape(-1,3)


def anillos(radios, tolerancia=.002):
    """Conserva los extremos y limita el error radial de cada tramo lineal."""
    r = np.asarray(radios)
    ultimo = len(r)-1
    fijos = sorted({0, ultimo, int(np.argmax(r)), int(np.argmin(r))})
    usados = set(fijos)
    pendientes = list(zip(fijos, fijos[1:]))
    while pendientes:
        i, j = pendientes.pop()
        if j-i <= 1:
            continue
        error = np.abs(r[i:j+1]-np.linspace(r[i], r[j], j-i+1))
        if error.max() > tolerancia*r.max() or j-i > 8:
            k = i+int(error.argmax()) if error.max() > tolerancia*r.max() else (i+j)//2
            usados.add(k)
            pendientes.extend([(i,k),(k,j)])
    return np.array(sorted(usados))


def acabado(img, botella):
    """Rugosidad estimada por contraste local. Sin alterar la tinta ni simular transparencia."""
    from PIL import Image, ImageFilter
    base = img.convert('L')
    base.thumbnail((512,512), Image.Resampling.LANCZOS)
    l = np.asarray(base, dtype=float)
    contraste = np.abs(l-np.asarray(base.filter(ImageFilter.GaussianBlur(1.6))))
    energia = Image.fromarray(np.uint8(np.clip(contraste*7,0,255))).filter(ImageFilter.GaussianBlur(3))
    # Zonas impresas o con relieve más mates que las áreas lisas.
    brillo = np.clip((l-210)/45,0,1)
    r = (.30 if botella else .68) + (.36 if botella else .20)*np.asarray(energia)/255
    # Evitar sumar un segundo reflejo fuerte sobre las altas luces ya fotografiadas.
    r += (.13 if botella else .075)*brillo
    if not botella:
        # Reflejo satinado moderado en zonas lisas de color, sin duplicar destellos.
        color = img.convert("RGB").resize(base.size,Image.Resampling.LANCZOS)
        croma = np.ptp(np.asarray(color.filter(ImageFilter.GaussianBlur(2))),axis=2)
        r -= .095*np.clip(croma/95,0,1)*np.clip((l-50)/90,0,1)*(1-brillo)*(1-np.asarray(energia)/255)
    g = Image.fromarray(np.uint8(np.round(r*255)))
    return Image.merge('RGB',(g,g,g))


def verificar_continuidad(v, f):
    """Un corte horizontal completo es incompatible con una botella de una pieza."""
    y=np.asarray(v)[:,1]
    h=np.ptp(y)
    if not np.isfinite(y).all() or h<=0 or not len(f):
        raise ValueError("Botella vacía o sin altura.")
    # Unir intervalos de triángulos, incluso si una costura UV duplica vértices.
    niveles=y[f]
    bajo,alto=niveles.min(axis=1),niveles.max(axis=1)
    orden=np.argsort(bajo)
    corte=bajo[orden][1:]-np.maximum.accumulate(alto[orden])[:-1]
    if np.any(corte>.003*h):
        raise ValueError("Botella cortada. Repite el recorrido con luz difusa, mostrando el cuello, la etiqueta y la base a la vez.")
