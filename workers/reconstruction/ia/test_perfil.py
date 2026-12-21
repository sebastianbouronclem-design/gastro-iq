import unittest
import numpy as np
from perfil import contorno, lateral


def aro(n, r, centro=0):
    t = np.arange(n)*2*np.pi/n
    return np.c_[centro+r*np.cos(t), np.full(n,.08), r*np.sin(t)]


def enlaces(n):
    return np.c_[np.arange(n),np.roll(np.arange(n),-1)]


class Perfil(unittest.TestCase):
    def test_isla_y_agujero(self):
        v = np.vstack([aro(64,1),aro(24,.03,.87),aro(32,.78)])
        e = np.vstack([enlaces(64),enlaces(24)+64,enlaces(32)+88])
        np.testing.assert_array_equal(contorno(v,e,1),e[:64])

    def test_abierto(self):
        self.assertEqual(len(contorno(aro(64,1),enlaces(64)[:-1],1)),0)

    def test_sin_pared_interior(self):
        self.assertEqual(len(contorno(aro(32,.04,.89),enlaces(32),1)),0)

    def test_forma(self):
        v = aro(48,1)
        w,f = lateral(v,enlaces(48),1)
        np.testing.assert_array_equal(w[:48],v)
        self.assertEqual(len(f),384)
        self.assertEqual(w[:,1].min(),0)
        self.assertTrue(np.all(np.hypot(w[-48:,0],w[-48:,2]) < 1))

    def test_apoyo_parcial(self):
        v = aro(48,1)
        v[:20,1] = 0
        w,f = lateral(v,enlaces(48),1)
        a,b,c = w[f].transpose(1,0,2)
        self.assertTrue(np.all(np.linalg.norm(np.cross(b-a,c-a),axis=1)>0))
        v[:,1] = 0
        self.assertEqual(len(lateral(v,enlaces(48),1)[1]),0)
