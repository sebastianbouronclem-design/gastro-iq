"""Distingue el contorno principal de agujeros y restos próximos al borde."""
import numpy as np


def contorno(v, borde, radio):
    # Componentes de aristas abiertas: una isla pequeña no debe crear una pared.
    grupos = {}
    for k, (i, j) in enumerate(borde):
        grupos.setdefault(i, []).append(k)
        grupos.setdefault(j, []).append(k)
    # Hasta dónde llega la malla en cada dirección: en un plato alargado el borde queda cerca del centro por dos lados.
    giro = lambda x, z: (np.mod(np.arctan2(z, x), 2*np.pi) * 24 / (2*np.pi)).astype(int) % 24
    alcance = np.zeros(24)
    np.maximum.at(alcance, giro(v[:, 0], v[:, 2]), np.hypot(v[:, 0], v[:, 2]))
    alcance = np.minimum(np.where(alcance > 0, alcance, radio), radio)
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
        q = r / alcance[giro(x, z)]
        if gap < np.pi/4 and np.median(q) >= .72 and q.min() > .58:
            candidatos.append((np.median(q), sorted(aristas)))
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


# ---------------------------------------------------------------------------------------------
# Tapete de escaneo: marcadores AprilTag 36h11 en posiciones conocidas. Da la escala real, el plano
# de la mesa y el centro sin adivinarlos. Marco resultante en metros: papel en y = 0, +Y arriba,
# x a la derecha y +z hacia el borde inferior del papel (el frente del plato).
# ---------------------------------------------------------------------------------------------

# Igual que tools/make-tapete.py: ancho, alto, radio libre, anillo (radio, lado), esquinas (lado, paso), primer id
FORMATOS = {"A2": (594, 420, 168, (186, 24), (36, 46), 0), "A3": (420, 297, 113, (126, 20), (27, 35), 200)}


def tapete(formato):
    w, h, r, (ra, la), (lado, paso), primero = FORMATOS[formato]
    tags = []
    for k in range(24):
        a = 2 * np.pi * (k + .5) / 24
        tags.append((primero + k, ra * np.cos(a), ra * np.sin(a), la))
    nx, ny = int((w - 18) // paso), int((h - 18) // paso)
    borde = lado * 5 / 8
    for j in range(ny):
        for i in range(nx):
            x, y = (i - (nx - 1) / 2) * paso, (j - (ny - 1) / 2) * paso
            if np.hypot(max(abs(x) - borde, 0), max(abs(y) - borde, 0)) >= ra + la * .72:
                tags.append((primero + len(tags), x, y, lado))
    return {"radio": r, "ancho": w, "alto": h, "tags": tags}


def esquinas(formato):
    """id → 4 esquinas en el papel (mm), en el orden de OpenCV: arriba-izquierda y en sentido horario."""
    out = {}
    for numero, x, y, lado in tapete(formato)["tags"]:
        s = lado / 2
        out[numero] = np.array([[x - s, y - s], [x + s, y - s], [x + s, y + s], [x - s, y + s]])
    return out


def camaras_con_foto(ruta, fotos=None):
    """Cámaras con su foto: carpeta con XMP de RealityScan o images.txt de COLMAP (con cameras.txt al lado).
    Cada una: foto, R (mundo → cámara), C (centro), f y centro óptico en píxeles, y distorsión radial."""
    import re
    from pathlib import Path
    from PIL import Image
    ruta = Path(ruta)
    out = []
    if ruta.is_dir():
        for xmp in sorted(ruta.glob("*.xmp")):
            foto = next((xmp.with_suffix(e) for e in (".jpg", ".jpeg", ".png", ".webp") if xmp.with_suffix(e).exists()), None)
            t = xmp.read_text(encoding="utf-8", errors="replace")

            def dato(nombre):
                m = re.search(rf"<xcr:{nombre}>([^<]+)<", t) or re.search(rf'xcr:{nombre}="([^"]+)"', t)
                return np.array(m.group(1).split(), dtype=float) if m else None
            C, R, f35 = dato("Position"), dato("Rotation"), dato("FocalLength35mm")
            if foto is None or C is None or R is None or f35 is None or C.shape != (3,) or R.size != 9:
                continue
            w, h = Image.open(foto).size
            lado = max(w, h)
            pu, pv = dato("PrincipalPointU"), dato("PrincipalPointV")
            k = dato("DistortionCoeficients")
            out.append({"foto": str(foto), "w": w, "h": h, "R": R.reshape(3, 3), "C": C, "f": float(f35[0]) / 36 * lado,
                        "cx": w / 2 + (float(pu[0]) * lado if pu is not None else 0),
                        "cy": h / 2 + (float(pv[0]) * lado if pv is not None else 0),
                        "k": tuple(np.r_[k if k is not None else [], np.zeros(3)][:3])})
        return out
    lentes = {}
    for l in (ruta.parent / "cameras.txt").read_text(encoding="utf-8").splitlines():
        p = l.split()
        if len(p) < 7 or p[0].startswith("#"):
            continue
        q = list(map(float, p[4:]))
        if p[1] in ("SIMPLE_RADIAL", "SIMPLE_PINHOLE", "RADIAL"):
            lentes[p[0]] = (q[0], q[1], q[2], tuple((q[3:] + [0, 0, 0])[:3]))
        elif p[1] in ("PINHOLE", "OPENCV"):
            lentes[p[0]] = ((q[0] + q[1]) / 2, q[2], q[3], tuple((q[4:6] + [0, 0, 0])[:3]))
    lineas = [l for l in ruta.read_text(encoding="utf-8").splitlines() if not l.startswith("#")]
    for l in lineas[::2]:
        p = l.split()
        if len(p) < 10 or p[8] not in lentes:
            continue
        qw, qx, qy, qz, *t = map(float, p[1:8])
        R = np.array([[1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw)],
                      [2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw)],
                      [2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy)]])
        foto = Path(fotos or ruta.parent) / " ".join(p[9:])
        if not foto.exists():
            continue
        f, cx, cy, k = lentes[p[8]]
        w, h = Image.open(foto).size
        out.append({"foto": str(foto), "w": w, "h": h, "R": R, "C": -R.T @ np.array(t), "f": f, "cx": cx, "cy": cy, "k": k})
    return out


def proyectar(cam, X):
    """Puntos del mundo → píxeles (u, v) y profundidad."""
    p = (np.asarray(X) - cam["C"]) @ cam["R"].T
    z = np.where(np.abs(p[:, 2]) < 1e-12, 1e-12, p[:, 2])
    x, y = p[:, 0] / z, p[:, 1] / z
    r2 = x * x + y * y
    k1, k2, k3 = cam["k"]
    d = 1 + r2 * (k1 + r2 * (k2 + r2 * k3))
    return np.c_[cam["cx"] + cam["f"] * d * x, cam["cy"] + cam["f"] * d * y], p[:, 2]


def rayos(cam, uv):
    """Píxeles → direcciones unitarias en el mundo (deshace la distorsión por iteración)."""
    q = (np.asarray(uv, float) - [cam["cx"], cam["cy"]]) / cam["f"]
    x = q.copy()
    k1, k2, k3 = cam["k"]
    for _ in range(8):
        r2 = (x ** 2).sum(1, keepdims=True)
        x = q / (1 + r2 * (k1 + r2 * (k2 + r2 * k3)))
    d = np.c_[x, np.ones(len(x))] @ cam["R"]
    return d / np.linalg.norm(d, axis=1, keepdims=True)


def leer_marcadores(cams, minimo=3):
    """Lee los marcadores de cada foto. Devuelve (formato, [(cámara, {id: 4 esquinas})…]) o None."""
    import cv2
    from concurrent.futures import ThreadPoolExecutor
    p = cv2.aruco.DetectorParameters()
    p.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
    p.cornerRefinementWinSize = 4
    detector = cv2.aruco.ArucoDetector(cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11), p)
    validos = {n: f for f in FORMATOS for n, *_ in tapete(f)["tags"]}

    def leer(cam):
        img = cv2.imdecode(np.fromfile(cam["foto"], dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
        if img is None or img.shape != (cam["h"], cam["w"]):
            return {}
        c, ids, _ = detector.detectMarkers(img)
        if ids is None:
            return {}
        # OpenCV sitúa el centro del primer píxel en 0; las cámaras, en 0,5.
        return {int(i): q[0].astype(float) + .5 for i, q in zip(ids.ravel(), c) if int(i) in validos}
    with ThreadPoolExecutor(3) as hilos:
        vistas = list(hilos.map(leer, cams))
    votos = {f: sum(validos[i] == f for v in vistas for i in v) for f in FORMATOS}
    formato = max(votos, key=votos.get)
    obs = [(c, {i: q for i, q in v.items() if validos[i] == formato}) for c, v in zip(cams, vistas)]
    obs = [(c, v) for c, v in obs if len(v) >= minimo]
    return (formato, obs) if len(obs) >= 6 else None


def semejanza(A, B):
    """s, R, t que llevan A a B (Umeyama)."""
    ma, mb = A.mean(0), B.mean(0)
    U, D, Vt = np.linalg.svd((B - mb).T @ (A - ma) / len(A))
    S = np.diag([1, 1, np.sign(np.linalg.det(U @ Vt))])
    R = U @ S @ Vt
    s = np.trace(np.diag(D) @ S) / max(((A - ma) ** 2).sum() / len(A), 1e-20)
    return s, R, mb - s * R @ ma


def situar_tapete(cams, escala=1.0):
    """Marco real a partir del tapete: {"M" (mundo → metros), "error" en mm, "formato", "tags", "fotos", "blanco"}
    o None si no hay tapete fiable. `escala`: lo que mide de verdad la línea de 10 cm entre 10."""
    from scipy.optimize import least_squares
    leido = leer_marcadores(cams)
    if not leido:
        return None
    formato, obs = leido
    papel = {n: np.c_[q[:, 0], np.zeros(4), q[:, 1]] * escala / 1000 for n, q in esquinas(formato).items()}

    def probar(simple):
        vistas = [({**c, "k": (0, 0, 0), "cx": c["w"] / 2, "cy": c["h"] / 2} if simple else c, v) for c, v in obs]
        haces = {}
        for c, v in vistas:
            for n, q in v.items():
                for e, d in enumerate(rayos(c, q)):
                    haces.setdefault((n, e), []).append((c["C"], d))
        A, B = [], []
        for (n, e), rs in haces.items():
            if len(rs) < 3:
                continue
            C, D = np.array([r[0] for r in rs]), np.array([r[1] for r in rs])
            w = np.ones(len(rs))
            for _ in range(6):  # punto más cercano a todos los rayos, restando peso a los que no encajan
                P = np.eye(3) - D[:, :, None] * D[:, None, :]
                X = np.linalg.lstsq((w[:, None, None] * P).sum(0), (w[:, None] * np.einsum("nij,nj->ni", P, C)).sum(0), rcond=None)[0]
                r = np.linalg.norm(np.einsum("nij,nj->ni", P, X - C), axis=1) / np.maximum(np.linalg.norm(X - C, axis=1), 1e-12)
                w = 1 / (1 + (r / max(np.median(r), 1e-5)) ** 2)
            A.append(papel[n][e])
            B.append(X)
        if len(A) < 24:
            return None
        A, B = np.array(A), np.array(B)
        rng, mejor = np.random.default_rng(1), (0, None)
        for _ in range(300):
            i = rng.choice(len(A), 4, replace=False)
            if np.linalg.svd(A[i] - A[i].mean(0), compute_uv=False)[1] < .04:
                continue
            s, R, t = semejanza(A[i], B[i])
            ok = np.linalg.norm((B - t) @ R / max(s, 1e-20) - A, axis=1) < .003
            if ok.sum() > mejor[0]:
                mejor = (ok.sum(), ok)
        if mejor[0] < .5 * len(A):
            return None
        s, R, t = semejanza(A[mejor[1]], B[mejor[1]])
        # Ajuste fino sobre lo que se ve en las fotos.
        puntos = [(c, np.vstack([papel[n] for n in v]), np.vstack(list(v.values()))) for c, v in vistas]

        def giro(w):
            a = np.linalg.norm(w)
            K = np.array([[0, -w[2], w[1]], [w[2], 0, -w[0]], [-w[1], w[0], 0]])
            return np.eye(3) + (np.sin(a) / a if a > 1e-12 else 1) * K + ((1 - np.cos(a)) / a ** 2 if a > 1e-9 else .5) * K @ K

        def residuo(q):
            Rq, sq, tq = giro(q[:3]) @ R, s * np.exp(q[3]), t + s * q[4:]
            return np.concatenate([(proyectar(c, sq * X @ Rq.T + tq)[0] - uv).ravel() for c, X, uv in puntos])
        fino = least_squares(residuo, np.zeros(7), loss="soft_l1", f_scale=1.0, max_nfev=40)
        q = fino.x
        R, s, t = giro(q[:3]) @ R, s * np.exp(q[3]), t + s * q[4:]
        error = np.linalg.norm((B - t) @ R / s - A, axis=1) * 1000
        M = np.eye(4)
        M[:3, :3], M[:3, 3] = R.T / s, -R.T @ t / s
        return {"M": M, "error": float(np.median(error)), "peor": float(np.percentile(error, 90)), "px": float(np.median(np.abs(fino.fun))),
                "formato": formato, "tags": len({n for _, v in obs for n in v}), "fotos": len(obs), "simple": simple}
    # Si los datos de la lente del archivo no siguen el convenio esperado, el modelo simple encaja mejor.
    opciones = [r for r in (probar(False), probar(True)) if r]
    if not opciones:
        return None
    mejor = min(opciones, key=lambda r: r["error"])
    if mejor["error"] > 2.0:
        return None
    mejor["blanco"] = blanco_papel(obs, papel)
    return mejor


LADOS = ["derecho", "de delante", "izquierdo", "de atrás"]  # del plato, visto desde la palabra FRENTE


def revisar_fotos(cams, total, marco):
    """¿Sirven las fotos? Se mira nada más situar las cámaras, antes del cálculo largo. Devuelve
    {"estado": "bien" | "duda" | "mal", "motivo", "situadas", "total", "hueco"}. Solo es "mal" cuando repetir es seguro."""
    n = len(cams)
    r = {"estado": "bien", "motivo": None, "situadas": n, "total": int(total), "hueco": None}
    if marco is None:
        if n < .6 * total:
            r.update(estado="duda", motivo=f"Solo encajan {n} de {total} fotos.")
        return r
    if n < 12:
        r.update(estado="mal", motivo=f"Solo encajan {n} de {total} fotos. Repite el escaneo más despacio, con más luz y sin mover el plato.")
        return r
    M = np.array(marco["M"])
    p = np.array([c["C"] for c in cams]) @ M[:3, :3].T + M[:3, 3]
    az = np.sort(np.mod(np.degrees(np.arctan2(p[:, 2], p[:, 0])), 360))
    huecos = np.diff(np.r_[az, az[0] + 360])
    k = int(np.argmax(huecos))
    lado = LADOS[int(np.round(((az[k] + huecos[k] / 2) % 360) / 90)) % 4]
    r["hueco"] = {"grados": round(float(huecos[k])), "lado": lado}
    if huecos[k] > 100:
        r.update(estado="mal", motivo=f"Faltan fotos del lado {lado} del plato. Repite el escaneo dando la vuelta completa.")
    elif huecos[k] > 60 or n < .6 * total:
        r.update(estado="duda", motivo=f"Hay pocas fotos del lado {lado} del plato." if huecos[k] > 60 else f"Solo encajan {n} de {total} fotos.")
    return r


def zona_tapete(texto, M, ancho, alto, altura=.35):
    """Zona de cálculo de RealityScan (.rsbox) ajustada a la hoja del tapete. Parte del archivo que escribe el propio
    programa y solo cambia centro, tamaño y giro. None si el archivo no es como se espera."""
    import re
    s = 1 / np.cbrt(np.linalg.det(np.array(M)[:3, :3]))  # unidades de la escena por metro
    inv = np.linalg.inv(np.array(M))
    x, y, z = np.meshgrid([-ancho / 2, ancho / 2], [-.03, altura], [-alto / 2, alto / 2])
    p = np.c_[x.ravel(), y.ravel(), z.ravel()] @ inv[:3, :3].T + inv[:3, 3]
    lo, hi = p.min(0) - .02 * s, p.max(0) + .02 * s
    cambios = {"widthHeightDepth": hi - lo, "centre": (lo + hi) / 2, "yawPitchRoll": np.zeros(3)}
    for nombre, valor in cambios.items():
        nuevo = " ".join(f"{float(q):.12g}" for q in valor)
        texto, n = re.subn(rf'(<{nombre}>)[^<]*(</{nombre}>)|(\b{nombre}=")[^"]*(")',
                           lambda m: (m[1] or m[3]) + nuevo + (m[2] or m[4]), texto)
        if n != 1 and nombre != "yawPitchRoll":
            return None
    residuo = re.search(r"<Residual([^>]*)>", texto)
    if residuo and not (re.search(r'R="1 0 0 0 1 0 0 0 1"', residuo[1]) and re.search(r's="1"', residuo[1])):
        return None
    return texto


def blanco_papel(obs, papel, maximo=16):
    """Color del papel junto a los marcadores: referencia de blanco bajo la luz del local."""
    from PIL import Image
    muestras = []
    for c, v in obs[:: max(1, len(obs) // maximo)]:
        img = np.asarray(Image.open(c["foto"]).convert("RGB"))
        for q in v.values():
            m = q.mean(0)
            # El marcador lleva un módulo negro alrededor; a 1/12 fuera de cada lado ya es papel.
            p = m + (np.vstack([(q[k] + q[(k + 1) % 4]) / 2 for k in range(4)]) - m) * 1.17
            p = p.astype(int)
            ok = (p >= 0).all(1) & (p[:, 0] < img.shape[1]) & (p[:, 1] < img.shape[0])
            muestras.extend(img[p[ok, 1], p[ok, 0]])
    m = np.array(muestras, dtype=float).reshape(-1, 3)
    m = m[m.max(1) < 253]  # sin zonas quemadas
    return np.median(m, axis=0).tolist() if len(m) > 40 else None
