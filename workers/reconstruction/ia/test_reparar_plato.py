import unittest
import numpy as np
from reparar_plato import parches, radio_sin_mesa


def anillo(r=.05, h=.05):
    t = np.arange(16) * np.pi / 8
    v = np.array([[a*np.cos(x), h, a*np.sin(x)] for a in [r, 1.] for x in t])
    f = []
    for i in range(16):
        j = (i+1) % 16
        f += [[i, j, j+16], [i, j+16, i+16]]
    return v, np.array(f)


def mesa():
    r, t = np.meshgrid(np.arange(.845, 1., .01), np.arange(96)*np.pi/48)
    return np.c_[(r*np.cos(t)).ravel(), np.where(r < .94, .03, 0).ravel(),
                 (r*np.sin(t)).ravel()]


class Reparacion(unittest.TestCase):
    def test_cierre_y_normales(self):
        v, f = anillo()
        c, t = parches(v, f, 1, .01)
        self.assertEqual((len(c), len(t)), (1, 16))
        a, b, d = np.vstack([v, c])[t].transpose(1, 0, 2)
        self.assertTrue((np.cross(b-a, d-a)[:, 1] > 0).all())
        self.assertEqual(len(parches(np.vstack([v,c]), np.vstack([f,t]), 1,.01)[0]), 0)

    def test_sin_inventar_comida(self):
        for v, f in [anillo(.32), anillo(h=.4), anillo(h=-.01)]:
            self.assertEqual(len(parches(v,f,1,.01)[0]), 0)

    def test_inclinado(self):
        v, f = anillo()
        v[0,1] += .04
        self.assertEqual(len(parches(v,f,1,.01)[0]), 0)

    def test_abierto(self):
        v, f = anillo()
        self.assertEqual(len(parches(v,f[2:],1,.01)[0]), 0)

    def test_franja(self):
        for escala in [.01, 1, 20]:
            self.assertAlmostEqual(radio_sin_mesa(mesa()*escala, escala, .01*escala), .94*escala)

    def test_captura_parcial(self):
        self.assertEqual(radio_sin_mesa(mesa()[:500],1,.01),1)

    def test_conservar_borde(self):
        v = mesa()
        v[:,1] = .025
        self.assertEqual(radio_sin_mesa(v,1,.01), 1)

    def test_borde_irregular(self):
        v = mesa()
        v[v[:,0] > 0,1] = .03
        self.assertEqual(radio_sin_mesa(v,1,.01),1)


if __name__ == '__main__':
    unittest.main()
