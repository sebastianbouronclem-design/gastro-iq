#!/usr/bin/env python3
"""RealityScan simulado para probar el motor sin el programa: escribe las mismas salidas con una escena conocida.
Las cámaras salen de poses.json (huella de cada foto → posición). SIM_FALLA=superficie hace fallar el segundo paso."""
import hashlib, json, os, re, sys
from pathlib import Path
import numpy as np
AQUI = Path(__file__).resolve()
sys.path.insert(0, str(AQUI.parents[2] / "ia"))
import trimesh
from test_formas import escena, superelipse
a = sys.argv[1:]
val = lambda k: a[a.index(k) + 1] if k in a else None
Path(os.environ["SIM_DIR"], "llamadas.txt").open("a").write(" ".join(x for x in a if x.startswith("-") and x != "-set") + "\n")
S, T = 3.7, np.array([2., -1., 5.])  # mundo del programa: otra escala, otro origen y la Y del papel hacia arriba
def mundo(p): return p * S + T
if val("-addFolder"):
    poses = json.loads(Path(os.environ["SIM_DIR"], "poses.json").read_text())
    for f in Path(val("-addFolder")).glob("*.jpg"):
        c = poses.get(hashlib.sha256(f.read_bytes()).hexdigest())
        if c is None or c.get("suelta"): continue
        n = lambda q: " ".join(f"{x:.12g}" for x in np.ravel(q))
        f.with_suffix(".xmp").write_text(f'<x xcr:FocalLength35mm="{c["f"] / max(c["w"], c["h"]) * 36}" xcr:PrincipalPointU="0" xcr:PrincipalPointV="0"><xcr:Position>{n(mundo(np.array(c["C"])))}</xcr:Position><xcr:Rotation>{n(c["R"])}</xcr:Rotation></x>')
if val("-exportReconstructionRegion"):
    Path(val("-exportReconstructionRegion")).write_text('<ReconstructionRegion globalCoordinateSystem="+proj=geocent" isGeoreferenced="0" isLatLon="0" yawPitchRoll="0 -0 0">\n<widthHeightDepth>40 40 40</widthHeightDepth>\n<Header magic="5395016" version="2"/>\n<CentreEuclid>\n<centre>0 0 0</centre>\n</CentreEuclid>\n<Residual R="1 0 0 0 1 0 0 0 1" t="0 0 0" s="1"/>\n</ReconstructionRegion>')
sale = val("-exportSelectedModel")
if sale and sale.endswith("escena.obj"):
    if os.environ.get("SIM_FALLA") == "superficie" and "-align" not in a: sys.exit(3)
    v, f = escena(superelipse(.16, .09, 9), lado=.6, paso=.003)
    v = mundo(v)
    if val("-setReconstructionRegion"):
        t = Path(val("-setReconstructionRegion")).read_text()
        q = lambda k: np.array(re.search(rf"<{k}>([^<]+)<", t)[1].split(), float)
        d = (np.abs(v - q("centre")) <= q("widthHeightDepth") / 2).all(1)
        f = f[d[f].all(1)]
    m = trimesh.Trimesh(v, f, process=False); m.remove_unreferenced_vertices()
    Path(os.environ["SIM_DIR"], "caras.txt").open("a").write(f"{len(m.faces)}\n")
    m.export(sale, include_normals=False, include_texture=False)
elif sale:
    from PIL import Image
    m = trimesh.load(val("-importModel"), force="mesh", process=False)
    q = (m.vertices - T) / S; uv = np.clip(np.c_[(q[:, 0] + .16) / .32, 1 - (q[:, 2] + .09) / .18], 0, 1)
    d = Path(sale).parent
    Image.open(Path(os.environ["SIM_DIR"], "dibujo.png")).save(d / "tex.png")
    (d / "plato-textura.mtl").write_text("newmtl m\nmap_Kd tex.png\n")
    with open(sale, "w") as o:
        o.write("mtllib plato-textura.mtl\nusemtl m\n")
        for x in m.vertices: o.write("v %.8f %.8f %.8f\n" % tuple(x))
        for x in uv: o.write("vt %.6f %.6f\n" % tuple(x))
        for x in m.faces + 1: o.write("f {0}/{0} {1}/{1} {2}/{2}\n".format(*x))
if val("-save"): Path(val("-save")).write_text("proyecto")
