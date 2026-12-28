"""Platos que no son un círculo: ovalados, cuadrados, alargados, triangulares y hechos a mano."""
import contextlib
import io
import unittest

import numpy as np
import trimesh
from scipy.spatial import cKDTree

import limpiar_escena as le
import reparar_plato as rp


def superelipse(a, b, n, giro=0.):
    def radio(t):
        x, z = np.cos(t - giro), np.sin(t - giro)
        return (abs(x / a) ** n + abs(z / b) ** n) ** (-1 / n)
    return radio


FORMAS = {
    "redondo": superelipse(.13, .13, 2),
    "a mano": lambda t: .13 * (1 + .022 * np.sin(2 * t + .4) + .018 * np.sin(3 * t + 1) + .008 * np.sin(5 * t)),
    "óvalo": superelipse(.16, .11, 2, .5),
    "cuadrado": superelipse(.12, .12, 8, .3),
    "rectangular": superelipse(.16, .09, 9, .2),
    "bandeja": superelipse(.18, .065, 9, .1),
    "triangular": lambda t: .12 * (1 + .13 * np.cos(3 * t)),
}
VUELTA = np.arange(720) * np.pi / 360


def escena(radio, vaso=False, alto=.022, ala=.02, paso=.002, lado=.24):
    """Plato con un ala del mismo ancho en todo el contorno, sobre una mesa. En metros."""
    x, z = np.meshgrid(np.arange(-lado, lado, paso), np.arange(-lado, lado, paso))
    t = np.linspace(0, 2 * np.pi, 12001)
    d = cKDTree(np.c_[np.cos(t), np.sin(t)] * radio(t)[:, None]).query(np.c_[x.ravel(), z.ravel()])[0].reshape(x.shape)
    dentro = np.hypot(x, z) <= radio(np.arctan2(z, x))
    y = np.where(dentro, np.interp(d, [0, ala, ala + .012], [alto, .9 * alto, .006]), 0)
    if vaso:
        y = np.where(np.hypot(x - .165, z) < .035, .09, y)
    y = y + np.random.default_rng(1).normal(size=y.shape) * np.where(y > 0, .0004, .0001)
    n = x.shape[1]
    a = (np.arange(x.shape[0] - 1)[:, None] * n + np.arange(n - 1)).ravel()
    return np.c_[x.ravel(), y.ravel(), z.ravel()], np.vstack([np.c_[a, a + n, a + 1], np.c_[a + 1, a + n, a + n + 1]])


def callado(f, *args):
    b = io.StringIO()
    with contextlib.redirect_stdout(b), contextlib.redirect_stderr(b):
        return f(*args), b.getvalue()


class Formas(unittest.TestCase):
    def test_con_tapete_mide_el_contorno_y_no_deforma_el_plato(self):
        for nombre, radio in FORMAS.items():
            with self.subTest(nombre):
                v, f = escena(radio)
                q = rp.contorno_exacto(v, .24)
                self.assertIsNotNone(q)
                real = cKDTree(np.c_[np.cos(VUELTA), np.sin(VUELTA)] * radio(VUELTA)[:, None])
                borde = rp.punto_borde(q["ajuste"], VUELTA) + q["ajuste"][:2]
                self.assertLess(np.percentile(real.query(borde)[0], 95), .002)
                hecho = rp.rehacer_vajilla(v, f[v[f, 1].max(1) > .002], q)
                self.assertIsNotNone(hecho)
                m = trimesh.Trimesh(hecho[0], hecho[1], process=False)
                p, cara = trimesh.sample.sample_surface(m, 20000, seed=1)
                p = p[m.face_normals[cara, 1] > .5]
                e = np.abs(p[:, 1] - v[cKDTree(v[:, [0, 2]]).query(p[:, [0, 2]])[1], 1])
                self.assertLess(np.percentile(e, 95), .002)

    def test_medidas_de_un_rectangulo(self):
        v, _ = escena(FORMAS["rectangular"])
        largo, fondo = rp.medidas(rp.contorno_exacto(v, .24)["ajuste"])
        self.assertAlmostEqual(largo, .32, delta=.003)
        self.assertAlmostEqual(fondo, .18, delta=.003)

    def test_plato_largo_en_el_tapete_pequeno(self):
        a = {"radio": .1485, "diag": .42}
        v, f = escena(superelipse(.16, .09, 9))
        quedan = le.piezas_del_plato(v, f, a)
        self.assertGreater(np.ptp(v[quedan][:, :, 0]), .315)
        v, f = escena(superelipse(.16, .09, 9, np.pi / 2))  # atravesado: no cabe
        with self.assertRaisesRegex(RuntimeError, "se sale del tapete"):
            le.piezas_del_plato(v, f, a)
        v, f = escena(FORMAS["redondo"])
        self.assertAlmostEqual(np.ptp(v[le.piezas_del_plato(v, f, a)][:, :, 0]), .26, delta=.006)

    def recorte(self, radio, **k):
        v, f = escena(radio, **k)
        m = trimesh.Trimesh(v * 7, f, process=False)
        a, _ = callado(le.analizar, np.asarray(m.vertices))
        caras, _ = callado(le.caras_del_plato, m, a)
        return v, f, m, a, caras

    def test_sin_tapete_no_corta_los_extremos(self):
        for nombre, radio in FORMAS.items():
            with self.subTest(nombre):
                v, f, m, a, caras = self.recorte(radio)
                c = v[f][:, :, [0, 2]].mean(1)
                dentro = np.hypot(*c.T) <= radio(np.arctan2(c[:, 1], c[:, 0]))
                quedan = np.zeros(len(f), bool)
                quedan[caras] = True
                self.assertGreater(quedan[dentro].mean(), .95)
                self.assertLess(quedan[~dentro].sum(), .03 * dentro.sum())
                limpia = trimesh.Trimesh(m.vertices, m.faces[caras], process=False)
                limpia.remove_unreferenced_vertices()
                self.assertIn("cerrado hasta la mesa", callado(le.faldon, limpia, a)[1])

    def test_un_vaso_pegado_no_cambia_la_forma(self):
        *_, a, _ = self.recorte(FORMAS["redondo"], vaso=True)
        self.assertNotIn("contorno", a)


if __name__ == "__main__":
    unittest.main()
