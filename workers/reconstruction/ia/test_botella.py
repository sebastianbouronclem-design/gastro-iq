import unittest
import numpy as np
from botella import perfil_botella, superficie


def ejemplo():
    rng = np.random.default_rng(42)
    h = rng.uniform(0, 3, 25000)
    t = rng.uniform(0, 2*np.pi, len(h))
    r = np.interp(h, [0, 1.4, 2.4, 2.6, 2.65, 3], [.46,.5,.21,.21,.25,.25])
    r[(h > 1.5) & (t < 1)] *= .6
    r += rng.normal(0,.01,len(r))
    return np.c_[r*np.cos(t)+.02, h, r*np.sin(t)-.05]


class Botella(unittest.TestCase):
    def test_perfil_con_reflejos(self):
        c,h,r = perfil_botella(ejemplo(), [0,0], .002, 3)
        np.testing.assert_allclose(c, [.02,-.05], atol=.01)
        self.assertAlmostEqual(h, 3, delta=.025)
        self.assertAlmostEqual(r[90], .25, delta=.025)
        self.assertAlmostEqual(r[72], .255, delta=.025)
        v,f = superficie(h,r)
        self.assertAlmostEqual(np.ptp(v[:,1])/np.ptp(v[:,0]),3)
        self.assertAlmostEqual(v[:,1].min(),0)
        edges = np.vstack([f[:,[0,1]],f[:,[1,2]],f[:,[2,0]]])
        _,count = np.unique(np.sort(edges,axis=1),axis=0,return_counts=True)
        self.assertTrue(np.all(count==2))

    def test_no_inventa_cuello(self):
        p = ejemplo()
        with self.assertRaises(ValueError):
            perfil_botella(p[(p[:,1]<1.6)|(p[:,1]>2.4)], [0,0],.002,3)

    def test_no_admite_plato(self):
        with self.assertRaises(ValueError):
            perfil_botella(ejemplo(), [0,0], .002, .3)
