#!/usr/bin/env python3
"""Fotos del tapete A2 desde posiciones conocidas: fotos.py CARPETA [completa|media|extra]"""
import hashlib, json, sys
from pathlib import Path
import cv2
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ia"))
import perfil
d = Path(sys.argv[1]); modo = sys.argv[2]; out = d / modo; out.mkdir(parents=True, exist_ok=True)
E = 4  # px por mm
t = perfil.tapete("A2"); papel = np.full((t["alto"] * E, t["ancho"] * E), 245, np.uint8)
dic = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11)
for n, x, y, l in t["tags"]:
    s = int(round(l * E)); i, j = int(round((x + t["ancho"] / 2) * E - s / 2)), int(round((y + t["alto"] / 2) * E - s / 2))
    papel[j:j + s, i:i + s] = cv2.aruco.generateImageMarker(dic, n, s)
w, h, f = 1920, 1440, 1700
vueltas = {"completa": [(e, a) for e, k in ((64, 12), (42, 20), (23, 20)) for a in np.arange(k) * 360 / k],
           "media": [(e, a) for e, k in ((64, 12), (42, 20), (23, 20)) for a in np.arange(k) * 200 / k],
           "extra": [(e, a) for e in (42, 23) for a in np.arange(5) * 12. + 3]}[modo]
from test_formas import escena, superelipse
R0 = superelipse(.16, .09, 9)
v, _ = escena(R0, lado=.17, paso=.00035)
v = v[np.hypot(v[:, 0], v[:, 2]) <= R0(np.arctan2(v[:, 2], v[:, 0]))]
dibujo = cv2.resize(np.random.default_rng(5).integers(60, 235, (18, 30, 3), dtype=np.uint8), (960, 540), interpolation=cv2.INTER_CUBIC)
cv2.imwrite(str(d / "dibujo.png"), dibujo)
color = dibujo[np.clip(((v[:, 2] + .09) / .18 * 540).astype(int), 0, 539), np.clip(((v[:, 0] + .16) / .32 * 960).astype(int), 0, 959)]
P = d / "poses.json"; poses = json.loads(P.read_text()) if P.exists() else {}
for k, (e, a) in enumerate(vueltas):
    e, a = np.radians([e, a]); C = .62 * np.array([np.cos(e) * np.cos(a), np.sin(e), np.cos(e) * np.sin(a)])
    z = -C / np.linalg.norm(C); x = np.cross(z, [0, 1, 0]); x /= np.linalg.norm(x); R = np.array([x, np.cross(z, x), z])
    K = np.array([[f, 0, w / 2], [0, f, h / 2], [0, 0, 1]])
    A = np.array([[1 / E / 1000, 0, -t["ancho"] / 2000], [0, 0, 0], [0, 1 / E / 1000, -t["alto"] / 2000]])
    H = K @ (R @ A + np.outer(-R @ C, [0, 0, 1]))
    img = cv2.warpPerspective(papel, H, (w, h), flags=cv2.INTER_AREA, borderValue=90)
    img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    q = (v - C) @ R.T; o = np.argsort(-q[:, 2]); u = (f * q[o, 0] / q[o, 2] + w / 2).astype(int); r = (f * q[o, 1] / q[o, 2] + h / 2).astype(int)
    ok = (u >= 0) & (u < w - 1) & (r >= 0) & (r < h - 1)
    for i, j in ((0, 0), (0, 1), (1, 0), (1, 1)): img[r[ok] + j, u[ok] + i] = color[o][ok]
    img = np.clip(img + np.random.default_rng(k + len(modo) * 100).normal(0, 3, img.shape), 0, 255).astype(np.uint8)
    b = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 88])[1].tobytes()
    (out / f"{k:03d}.jpg").write_bytes(b)
    poses[hashlib.sha256(b).hexdigest()] = {"C": C.tolist(), "R": R.tolist(), "f": f, "w": w, "h": h}
P.write_text(json.dumps(poses))
print(len(vueltas))
