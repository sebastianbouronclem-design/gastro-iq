import unittest
import numpy as np
from PIL import Image
from calidad_3d import proteger_atlas, suavizar


class Calidad(unittest.TestCase):
    def test_negro_real_y_borde(self):
        a = np.zeros((65,65,3), np.uint8)
        a[16:49,16:49] = [160,65,20]
        a[30:35,30:35] = 0
        uv = np.array([[.25,.25],[.75,.25],[.75,.75],[.25,.25],[.75,.75],[.25,.75]])
        b = np.asarray(proteger_atlas(Image.fromarray(a),uv,6))
        np.testing.assert_array_equal(b[16:49,16:49],a[16:49,16:49])
        np.testing.assert_array_equal(b[32,15],[160,65,20])
        self.assertFalse(b[32,0].any())

    def test_union_de_bloques_y_eje_v(self):
        a = np.zeros((101,1025,3),np.uint8)
        a[10:31,500:511] = 150
        uv = np.array([[500/1024,.9],[510/1024,.9],[510/1024,.7]])
        b = np.asarray(proteger_atlas(Image.fromarray(a),uv))
        self.assertEqual(b[15,514,0],150)
        self.assertEqual(b[80,514,0],0)

    def test_uv_repetidas(self):
        a = Image.new("RGB",(20,20))
        self.assertEqual(proteger_atlas(a,[[0,0],[1,1],[2,2]]).tobytes(),a.tobytes())

    def setUp(self):
        self.v = np.array([[0,.051,0],[-.05,.05,-.05],[-.05,.05,.05],
                           [.05,.05,.05],[.05,.05,-.05]])
        self.f = np.array([[0,1,2],[0,2,3],[0,3,4],[0,4,1]])

    def test_ruido_y_contorno(self):
        o = suavizar(self.v,self.f,1,.005)
        self.assertAlmostEqual(o[0,1],.05065)
        np.testing.assert_array_equal(o[1:],self.v[1:])
        np.testing.assert_array_equal(o[:,[0,2]],self.v[:,[0,2]])

    def test_relieve(self):
        self.v[0,1] = .15
        np.testing.assert_array_equal(suavizar(self.v,self.f,1,.005),self.v)

    def test_borde_abierto(self):
        np.testing.assert_array_equal(suavizar(self.v,self.f[:-1],1,.005),self.v)

class Material(unittest.TestCase):
    def test_esmalte(self):
        from calidad_3d import ceramica
        from PIL import Image
        uv=np.zeros((10,3,2))
        r=np.full((10,3),.9)
        self.assertIsNone(ceramica(Image.new('RGB',(8,8),'white'),uv,r))
        np.testing.assert_array_equal(ceramica(Image.new('RGB',(8,8),(150,170,200)),uv,r),[150,170,200])

    def test_normales(self):
        from calidad_3d import normales_suaves
        v=np.array([[0,0,0],[0,0,1],[1,0,0],[1,.1,1]])
        n=normales_suaves(v,np.array([[0,1,2],[2,1,3]]))
        np.testing.assert_allclose(n[2],n[3])
        np.testing.assert_allclose(np.linalg.norm(n,axis=1),1)
