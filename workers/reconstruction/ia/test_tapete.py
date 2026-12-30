"""Tapete de escaneo: medidas exactas, vajilla y nota de parecido."""
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

import perfil
import reparar_plato as rp


def camaras(n=18, f=1500, w=1440, h=1920):
    out = []
    for i in range(n):
        a, e = 2 * np.pi * i / n, np.radians([35, 60, 22][i % 3])
        C = .5 * np.array([np.cos(e) * np.cos(a), np.sin(e), np.cos(e) * np.sin(a)])
        z = -C / np.linalg.norm(C)
        x = np.cross(z, [0, 1, 0])
        x /= np.linalg.norm(x)
        out.append({"foto": "", "w": w, "h": h, "f": f, "cx": w / 2, "cy": h / 2, "k": (.01, 0, 0), "C": C, "R": np.array([x, np.cross(z, x), z])})
    return out


def mundo(c, s, Q, t):
    return {**c, "C": s * Q @ c["C"] + t, "R": c["R"] @ Q.T}


class Tapete(unittest.TestCase):
    def test_disposicion_igual_que_el_pdf(self):
        ruta = Path(__file__).resolve().parents[3] / "apps/carta-lab/tapete/tapete.json"
        if not ruta.exists():
            self.skipTest("sin el repositorio completo")
        for formato, t in json.loads(ruta.read_text(encoding="utf-8"))["formatos"].items():
            mio = perfil.tapete(formato)
            self.assertEqual(len(mio["tags"]), len(t["tags"]))
            np.testing.assert_allclose(np.array(mio["tags"], float), np.array(t["tags"], float), atol=.006)

    def test_escala_plano_y_centro_en_un_mundo_cualquiera(self):
        rng = np.random.default_rng(2)
        Q, _ = np.linalg.qr(rng.normal(size=(3, 3)))
        Q *= np.sign(np.linalg.det(Q))
        s, t = 6.2, np.array([3., -1., 8.])
        cams = [mundo(c, s, Q, t) for c in camaras()]
        papel = {n: np.c_[q[:, 0], np.zeros(4), q[:, 1]] / 1000 for n, q in perfil.esquinas("A2").items()}
        obs = []
        for c in cams:
            v = {n: perfil.proyectar(c, s * X @ Q.T + t)[0] + rng.normal(size=(4, 2)) * .4 for n, X in papel.items()}
            v = {n: q for n, q in v.items() if (q > 0).all() and (q < [c["w"], c["h"]]).all()}
            malo = list(v)[0]  # un marcador mal leído no debe mover el resultado
            v[malo] = v[malo] + 60
            obs.append((c, v))
        original, blanco = perfil.leer_marcadores, perfil.blanco_papel
        try:
            perfil.leer_marcadores, perfil.blanco_papel = lambda _: ("A2", obs), lambda *_: None
            r = perfil.situar_tapete(cams)
            grande = perfil.situar_tapete(cams, 1.03)
        finally:
            perfil.leer_marcadores, perfil.blanco_papel = original, blanco
        X = np.array([[.12, .04, -.1], [0, 0, 0], [-.1, .02, .09]])
        P = (s * X @ Q.T + t) @ r["M"][:3, :3].T + r["M"][:3, 3]
        self.assertLess(np.abs(P - X).max(), .0004)
        P = (s * X @ Q.T + t) @ grande["M"][:3, :3].T + grande["M"][:3, 3]
        np.testing.assert_allclose(P, X * 1.03, atol=.0005)


class Revision(unittest.TestCase):
    marco = {"M": np.eye(4).tolist()}

    def test_solo_rechaza_cuando_repetir_es_seguro(self):
        cams = camaras(54)
        r = perfil.revisar_fotos(cams, 54, self.marco)
        self.assertEqual((r["estado"], r["situadas"]), ("bien", 54))
        self.assertEqual(perfil.revisar_fotos(cams[::2], 54, self.marco)["estado"], "duda")
        self.assertEqual(perfil.revisar_fotos(cams[::6], 54, self.marco)["estado"], "mal")
        grados = lambda c: np.degrees(np.arctan2(c["C"][2], c["C"][0])) % 360
        for centro, lado in ((0, "derecho"), (90, "de delante"), (180, "izquierdo"), (270, "de atrás")):
            media = [c for c in camaras(108) if abs((grados(c) - centro + 180) % 360 - 180) > 65]
            r = perfil.revisar_fotos(media, len(media), self.marco)
            self.assertEqual(r["estado"], "mal")
            self.assertIn(f"lado {lado} ", r["motivo"])
        # Sin tapete no se sabe hacia dónde mira cada foto: nunca se rechaza aquí.
        self.assertNotEqual(perfil.revisar_fotos(cams[:5], 54, None)["estado"], "mal")

    def test_zona_de_calculo_contiene_la_hoja(self):
        import re
        Q, _ = np.linalg.qr(np.random.default_rng(4).normal(size=(3, 3)))
        Q *= np.sign(np.linalg.det(Q))
        s, t = 5., np.array([1., 2., 3.])
        M = np.eye(4)
        M[:3, :3], M[:3, 3] = Q.T / s, -Q.T @ t / s
        num = lambda x, k: np.array(re.search(rf'{k}(?:>|=")([^<"]+)', x)[1].split(), float)
        for base in ('<R yawPitchRoll="1 2 3" widthHeightDepth="9 9 9"><centre>0 0 0</centre><Residual R="1 0 0 0 1 0 0 0 1" t="0 0 0" s="1"/></R>',
                     '<R yawPitchRoll="1 2 3"><widthHeightDepth>9 9 9</widthHeightDepth><centre>0 0 0</centre></R>'):
            x = perfil.zona_tapete(base, M, .594, .42)
            for p in ([.297, 0, .21], [-.297, .3, -.21], [0, 0, 0]):
                self.assertTrue((np.abs(s * Q @ p + t - num(x, "centre")) <= num(x, "widthHeightDepth") / 2).all())
            self.assertEqual(num(x, "yawPitchRoll").tolist(), [0, 0, 0])
        self.assertIsNone(perfil.zona_tapete("<R/>", M, .594, .42))


def plato(R=.13, alto=.022, ruido=.0006, comida=True):
    g = .0016
    x, z = np.meshgrid(np.arange(-.2, .2, g), np.arange(-.2, .2, g))
    r = np.hypot(x, z) / R
    y = np.where(r <= 1, alto * np.interp(r, [0, .55, .75, 1], [.3, .3, .55, 1]), 0)
    if comida:
        y = np.maximum(y, .04 * np.sqrt(np.clip(1 - (np.hypot(x, z) / .05) ** 2, 0, 1)))
    y = y + np.random.default_rng(1).normal(size=y.shape) * np.where(y > 0, ruido, .0001)
    n = x.shape[1]
    a = (np.arange(x.shape[0] - 1)[:, None] * n + np.arange(n - 1)).ravel()
    return np.c_[x.ravel(), y.ravel(), z.ravel()], np.vstack([np.c_[a, a + n, a + 1], np.c_[a + 1, a + n, a + n + 1]])


class Vajilla(unittest.TestCase):
    def test_mide_y_rehace_el_borde(self):
        v, f = plato()
        q = rp.contorno_exacto(v, .19)
        self.assertEqual(q["forma"], "círculo")
        self.assertAlmostEqual(q["ajuste"][2], .13, delta=.0015)
        self.assertAlmostEqual(q["alto"], .022, delta=.0015)
        f = f[v[f, 1].max(1) > .002]
        tv, tf, ov, of, resumen = rp.rehacer_vajilla(v, f, q)
        self.assertAlmostEqual(resumen["widthCm"], 26, delta=.3)
        self.assertEqual(tf.max() < len(tv) and of.max() < len(ov), True)
        # Nada por debajo de la mesa ni más ancho que el plato; la comida del centro se conserva.
        self.assertGreaterEqual(min(tv[:, 1].min(), ov[:, 1].min()), -1e-6)
        self.assertLess(np.hypot(tv[:, 0], tv[:, 2]).max(), .1325)
        self.assertGreater(tv[:, 1].max(), .038)
        # Las caras de arriba miran hacia arriba.
        p = tv[tf]
        n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
        arriba = np.hypot(*p.mean(1)[:, [0, 2]].T) < .12
        self.assertGreater((n[arriba, 1] > 0).mean(), .99)

    def test_formato_que_acepta_el_servidor(self):
        v, f = plato()
        r = rp.rehacer_vajilla(v, f[v[f, 1].max(1) > .002], rp.contorno_exacto(v, .19))[4]
        json.dumps(r)
        for clave in ("arriba", "lateral"):
            self.assertTrue(3 <= len(r[clave]) <= 80)
            self.assertTrue(all(0 <= a <= 1.2 and -.5 <= h <= 3 for a, h in r[clave]))

    def test_sin_borde_regular_no_inventa_vajilla(self):
        rng = np.random.default_rng(3)
        a, d = rng.uniform(0, 2 * np.pi, 40000), np.sqrt(rng.random(40000))
        r = d * (.09 + .03 * np.sin(3 * a))
        self.assertIsNone(rp.contorno_exacto(np.c_[r * np.cos(a), .01 + .015 * rng.random(40000), r * np.sin(a)], .2))


class Parecido(unittest.TestCase):
    def test_distingue_un_buen_modelo_de_uno_malo(self):
        import cv2
        from PIL import Image
        from calidad_3d import parecido
        # Cuadro plano con dibujo: la foto se obtiene proyectándolo, así que la verdad es exacta.
        rng = np.random.default_rng(5)
        dibujo = cv2.resize(rng.integers(30, 225, (24, 24, 3), dtype=np.uint8), (720, 720), interpolation=cv2.INTER_CUBIC)
        n = 60
        t = np.linspace(-.1, .1, n + 1)
        x, z = np.meshgrid(t, t)
        v = np.c_[x.ravel(), np.zeros(x.size), z.ravel()]
        a = (np.arange(n)[:, None] * (n + 1) + np.arange(n)).ravel()
        f = np.vstack([np.c_[a, a + n + 1, a + 1], np.c_[a + 1, a + n + 1, a + n + 2]])
        uv = np.c_[(x.ravel() + .1) / .2, 1 - (z.ravel() + .1) / .2][f]
        with tempfile.TemporaryDirectory() as d:
            cams = []
            for i, c in enumerate(camaras(12, 900, 720, 960)):
                c["k"] = (0, 0, 0)
                q = perfil.proyectar(c, np.array([[-.1, 0, -.1], [.1, 0, -.1], [.1, 0, .1], [-.1, 0, .1]]))[0]
                H = cv2.getPerspectiveTransform(np.float32([[0, 0], [720, 0], [720, 720], [0, 720]]), np.float32(q))
                foto = cv2.warpPerspective(dibujo, H, (720, 960), borderValue=(128, 120, 110))
                c["foto"] = str(Path(d) / f"{i}.png")
                Image.fromarray(foto).save(c["foto"])
                cams.append(c)
            img = Image.fromarray(dibujo)
            bueno = parecido(v, f, uv, img, cams, np.eye(4), n=400_000)
            girado = parecido(v, f, 1 - uv, img, cams, np.eye(4), n=400_000)
            grande = parecido(v * 1.3, f, uv, img, cams, np.eye(4), n=400_000)
        self.assertGreater(bueno["parecido"], 85)
        self.assertLess(girado["parecido"], 40)
        self.assertLess(grande["parecido"], 45)


if __name__ == "__main__":
    unittest.main()
