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

    def test_acabado_conserva_diametro_y_reduce_ondulacion(self):
        from botella import afinar_perfil
        r = .5 + .004*(-1.)**np.arange(97)
        r[65:85] = .2
        r[85:] = .25
        limpio = afinar_perfil(r)
        self.assertAlmostEqual(limpio.max(),r.max())
        self.assertLess(np.std(limpio[10:50]),.001)
        self.assertGreater(limpio[88]-limpio[81],.035)

    def test_textura_no_amplifica_ruido_ni_quema_blancos(self):
        from botella import detalle_textura
        from PIL import Image
        src = np.full((520,128,3),90,dtype=np.uint8)
        src[:,64:] = 160
        src[:,110:] = 255
        out = np.asarray(detalle_textura(Image.fromarray(src)))
        self.assertGreater(int(out[0,64,0])-int(out[0,63,0]),70)
        self.assertLessEqual(np.abs(out.astype(int)-src).max(),11)
        np.testing.assert_array_equal(out[0],out[256])
        np.testing.assert_array_equal(out[:,110:],src[:,110:])

    def test_normales_sin_costuras_y_tapas_planas(self):
        from botella import normales_botella
        v,f = superficie(3,np.full(8,.5),32)
        t = v[f].reshape(-1,3)
        n = normales_botella(t,np.arange(len(t)).reshape(-1,3))
        np.testing.assert_allclose(np.linalg.norm(n,axis=1),1,atol=1e-6)
        np.testing.assert_allclose(n[-96:,1],1)
        np.testing.assert_allclose(n[-192:-96,1],-1)
        side = t[:-192]
        for i in [0,23,62]:
            mask = (side==side[i]).all(axis=1)
            self.assertLess(np.ptp(n[:-192][mask],axis=0).max(),1e-6)

class Fidelidad(unittest.TestCase):
    def test_error_y_extremos(self):
        from botella import anillos
        _, h, r = perfil_botella(ejemplo(),[0,0],.002,3)
        a = anillos(r)
        self.assertLess(len(a),len(r))
        self.assertLessEqual(np.max(np.abs(r-np.interp(np.arange(len(r)),a,r[a]))),.002*r.max())
        v, f = superficie(h,r,adaptativa=True)
        np.testing.assert_allclose(np.ptp(v,axis=0),[2*r.max(),h,2*r.max()])

    def test_material(self):
        from botella import acabado
        from PIL import Image
        x = np.full((100,100),120,dtype='uint8')
        x[:,50::2] = 0
        a = Image.fromarray(x)
        r = np.asarray(acabado(a,True))[:,:,1]
        self.assertGreater(r[50,75],r[50,10])
        self.assertGreater(np.asarray(acabado(a,False))[50,10,1],r[50,10])

    def test_reflejo_local_y_color(self):
        from botella import detalle_textura
        from PIL import Image
        rgb=np.full((40,40,3),110,dtype='uint8')
        rgb[15,15]=255
        rgb[25,25]=[255,235,128]
        out=np.asarray(detalle_textura(Image.fromarray(rgb)))
        self.assertLess(out[15,15,0],255)
        self.assertEqual(out[25,25,0],255)
        np.testing.assert_array_equal(out[0,0],rgb[0,0])

    def test_satinado_solo_en_color_medio(self):
        from botella import acabado
        from PIL import Image
        def valor(color):
            return acabado(Image.new('RGB',(32,32),color),False).getpixel((0,0))[1]
        self.assertLess(valor((220,140,40)),valor((160,160,160)))
        self.assertGreater(valor('white'),valor((160,160,160)))

    def test_corte_en_cuello_y_costuras_uv(self):
        from botella import verificar_continuidad
        v,f=superficie(3,np.linspace(.5,.15,40))
        verificar_continuidad(v[f].reshape(-1,3),np.arange(f.size).reshape(-1,3))
        con_corte=f[~((v[f,1].min(axis=1)<2.04)&(v[f,1].max(axis=1)>2.04))]
        with self.assertRaisesRegex(ValueError,'cortada'):
            verificar_continuidad(v,con_corte)
