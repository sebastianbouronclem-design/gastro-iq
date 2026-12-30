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


class Vajilla(unittest.TestCase):
    def test_la_carcasa_no_asoma_por_el_plato_fotografiado(self):
        """Un plato más hondo que el perfil de la carcasa: antes asomaba en manchas lisas."""
        from reparar_plato import ARRIBA_CASCO, casco_vajilla
        import trimesh
        ajuste, alto = np.array([0, 0, 1., 1., 0, 2.]), .19
        g = np.arange(-1, 1.001, .01)
        x, z = np.meshgrid(g, g)
        r = np.hypot(x, z).ravel()
        y = np.interp(r, *np.array(ARRIBA_CASCO).T) * alto - np.where(r < .9, .012 * (1 + np.sin(9 * x.ravel())), 0)
        visto = np.c_[x.ravel(), y, z.ravel()][r < .98]
        def asoma(v, f):
            m = trimesh.Trimesh(v, f, process=False)
            p, cara = trimesh.sample.sample_surface(m, 40000, seed=1)
            p = p[(m.face_normals[cara, 1] > .3) & (np.hypot(p[:, 0], p[:, 2]) < .88)]
            i = np.rint((p[:, [0, 2]] + 1) / .01).astype(int)
            return (p[:, 1] > y.reshape(x.shape)[i[:, 1], i[:, 0]]).mean()
        self.assertGreater(asoma(*casco_vajilla(ajuste, alto)), .5)
        v, f = casco_vajilla(ajuste, alto, visto=visto)
        self.assertLess(asoma(v, f), .01)
        self.assertGreaterEqual(v[:, 1].min(), 0)

    def test_recorte_limpio_con_apoyo(self):
        from reparar_plato import detectar_vajilla
        v=self.escena()
        x,z=v[:,0]-.1,v[:,2]+.1
        r=np.hypot(x,z)/.71
        apoyo=v[(r<.65)&(r>.41)].copy()
        apoyo[:,1]=0
        limpio=np.vstack([v[r<=1],apoyo])
        self.assertIsNotNone(detectar_vajilla(limpio))
        self.assertIsNone(detectar_vajilla(limpio[limpio[:,2]<.18]))

    def test_alisado_local_respeta_centro_y_dibujo(self):
        from reparar_plato import alisar_esmalte
        from PIL import Image
        v=np.zeros((90,3))
        v[:,1]=np.tile([.78,.8,.82],30)
        r=np.full(90,.9)
        r[0]=.45
        uv=np.zeros((30,3,2))
        uv[0,2,0]=1
        foto=Image.fromarray(np.array([[[190,190,190],[140,55,30]]],dtype='uint8'))
        antes=v.copy()
        alisar_esmalte(v,np.arange(90).reshape(30,3),r,1,uv,foto,np.array([190]*3))
        np.testing.assert_array_equal(v[[0,2]],antes[[0,2]])
        self.assertLess(np.std(v[3:,1]),.5*np.std(antes[3:,1]))

    def escena(self,n=2,b=.71):
        x,z=np.mgrid[-1:1:151j,-1:1:151j].reshape(2,-1)
        r=(abs((x-.1)/.71)**n+abs((z+.1)/b)**n)**(1/n)
        return np.c_[x,np.where(r<=1,.11+.04*r+.06*(r<.35),0),z]

    def test_ajuste_descentrado_y_pie(self):
        from reparar_plato import detectar_vajilla, casco_vajilla
        import trimesh
        for n,b,k in [(2,.71,.01),(2,.51,1),(6,.62,20)]:
            a,r,alto,suelo=detectar_vajilla(self.escena(n,b)*k)
            np.testing.assert_allclose(a[:2]/k,[.1,-.1],atol=.015)
            np.testing.assert_allclose(sorted(a[2:4]/k),[b,.71],atol=.035)
            v,f=casco_vajilla(a,alto-suelo)
            self.assertTrue(trimesh.Trimesh(v,f,process=False).is_volume)
            self.assertEqual(v[:,1].min(),0)

    def test_datos_incompletos_y_salientes(self):
        from reparar_plato import detectar_vajilla
        v=self.escena()
        self.assertIsNone(detectar_vajilla(v[v[:,0]<.15]))
        v[v[:,0]>.88,1]=.24
        self.assertIsNone(detectar_vajilla(v))
        v[:,1]=0
        self.assertIsNone(detectar_vajilla(v))


if __name__ == '__main__':
    unittest.main()
