"""Genera los 5 modelos PROVISIONALES de la Fase 0 (Laboratorio 3D).

No son escaneos: son figuras simples a tamaño real para probar la carta,
el visor 3D y la AR mientras llegan los escaneos de platos reales.

Unidades: metros (glTF). Eje vertical: +Y. Base del plato en y = 0.

Uso:
    pip install trimesh
    python tools/make-placeholders.py apps/carta-lab/models
"""
import math
import random
import sys
from pathlib import Path

import numpy as np
import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual import TextureVisuals

CM = 0.01
random.seed(7)


def mat(rgb, rough=0.8, metal=0.0):
    r, g, b = rgb
    return PBRMaterial(
        baseColorFactor=[r, g, b, 255], roughnessFactor=rough, metallicFactor=metal
    )


def paint(mesh, rgb, rough=0.8):
    mesh.visual = TextureVisuals(material=mat(rgb, rough))
    return mesh


def cyl(r_cm, h_cm, z_cm, rgb, sections=48, rough=0.8):
    """Cilindro vertical (eje Z mientras se construye) con la base en z_cm."""
    m = trimesh.creation.cylinder(radius=r_cm * CM, height=h_cm * CM, sections=sections)
    m.apply_translation([0, 0, (z_cm + h_cm / 2) * CM])
    return paint(m, rgb, rough)


def dome(r_cm, h_cm, z_cm, rgb, rough=0.7):
    """Semiesfera achatada (pan, salsa)."""
    m = trimesh.creation.icosphere(subdivisions=3, radius=1.0)
    m = m.slice_plane([0, 0, 0], [0, 0, 1])  # base abierta: queda apoyada sobre otra capa
    m.apply_scale([r_cm * CM, r_cm * CM, h_cm * CM])
    m.apply_translation([0, 0, z_cm * CM])
    return paint(m, rgb, rough)


def blob(r_cm, squash, pos_cm, rgb, rough=0.8):
    m = trimesh.creation.icosphere(subdivisions=2, radius=r_cm * CM)
    m.apply_scale([1, 1, squash])
    m.apply_translation(np.array(pos_cm) * CM)
    return paint(m, rgb, rough)


def box(x_cm, y_cm, z_cm, pos_cm, rgb, rot_deg=0, rough=0.8):
    m = trimesh.creation.box(extents=[x_cm * CM, y_cm * CM, z_cm * CM])
    if rot_deg:
        m.apply_transform(trimesh.transformations.rotation_matrix(math.radians(rot_deg), [0, 0, 1]))
    m.apply_translation(np.array(pos_cm) * CM)
    return paint(m, rgb, rough)


def round_plate(diam_cm, rgb=(245, 245, 240)):
    r = diam_cm / 2
    base = cyl(r - 1.2, 0.6, 0, rgb, sections=64, rough=0.35)
    rim = trimesh.creation.annulus(r_min=(r - 1.6) * CM, r_max=r * CM, height=1.4 * CM, sections=64)
    rim.apply_translation([0, 0, 0.7 * CM])
    paint(rim, rgb, rough=0.35)
    return [base, rim]


def burger():
    parts = round_plate(27)
    z = 0.6
    parts.append(cyl(5.5, 2.0, z, (214, 160, 90))); z += 2.0            # pan base
    parts.append(cyl(6.2, 0.4, z, (96, 160, 60), sections=24)); z += 0.4  # lechuga
    parts.append(cyl(5.8, 1.6, z, (92, 52, 30), rough=0.9)); z += 1.6   # carne
    parts.append(box(10, 10, 0.3, [0, 0, (z + 0.15)], (245, 190, 40), rot_deg=45)); z += 0.3  # queso
    parts.append(cyl(5.0, 0.6, z, (210, 45, 40))); z += 0.6             # tomate
    parts.append(dome(5.6, 3.4, z, (204, 140, 70), rough=0.6))          # pan superior
    for _ in range(14):  # sésamo
        a = random.uniform(0, 2 * math.pi)
        d = random.uniform(0.5, 3.8)
        h = z + 3.4 * math.sqrt(max(0.0, 1 - (d / 5.6) ** 2))
        parts.append(blob(0.25, 0.5, [d * math.cos(a), d * math.sin(a), h], (240, 225, 180)))
    return parts


def pizza():
    parts = round_plate(32)
    parts.append(cyl(15, 1.0, 0.6, (222, 170, 100), sections=64))   # masa
    parts.append(cyl(13.6, 0.2, 1.6, (190, 40, 30), sections=64))   # tomate
    for i in range(11):  # mozzarella
        a = i * 2 * math.pi / 11 + random.uniform(-0.2, 0.2)
        d = random.choice([4.5, 9.5]) + random.uniform(-1, 1)
        parts.append(blob(1.6, 0.35, [d * math.cos(a), d * math.sin(a), 1.85], (250, 245, 230), rough=0.5))
    for i in range(5):  # albahaca
        a = i * 2 * math.pi / 5 + 0.4
        parts.append(blob(1.1, 0.15, [7 * math.cos(a), 7 * math.sin(a), 2.15], (40, 120, 40)))
    return parts


def sushi():
    parts = [box(28, 12, 1.2, [0, 0, 0.6], (35, 35, 38), rough=0.6)]  # pizarra
    for row in (-2.8, 2.8):
        for col in (-8.5, 0, 8.5):
            parts.append(box(4.6, 2.2, 1.6, [col, row, 1.2 + 0.8], (248, 248, 242), rough=0.9))      # arroz
            parts.append(box(5.6, 2.6, 0.6, [col, row, 1.2 + 1.6 + 0.3], (245, 130, 70), rough=0.4))  # salmón
    return parts


def pasta():
    parts = round_plate(27)
    parts.append(cyl(10.5, 0.4, 0.6, (245, 245, 240), sections=64))
    for i in range(16):  # espaguetis enrollados
        t = trimesh.creation.torus(
            major_radius=random.uniform(2.5, 5.5) * CM, minor_radius=0.22 * CM,
            major_sections=40, minor_sections=6,
        )
        rot = trimesh.transformations.euler_matrix(
            random.uniform(-0.5, 0.5), random.uniform(-0.5, 0.5), random.uniform(0, math.pi))
        t.apply_transform(rot)
        t.apply_translation([random.uniform(-1.5, 1.5) * CM, random.uniform(-1.5, 1.5) * CM,
                             (1.3 + i * 0.22) * CM])
        parts.append(paint(t, (240, 205, 120), rough=0.6))
    parts.append(dome(4.2, 2.0, 4.6, (150, 45, 25), rough=0.5))      # boloñesa
    for _ in range(10):  # parmesano
        a = random.uniform(0, 2 * math.pi); d = random.uniform(0, 3)
        parts.append(blob(0.3, 0.6, [d * math.cos(a), d * math.sin(a), 6.3], (250, 240, 200)))
    return parts


def cheesecake():
    parts = round_plate(20)
    parts.append(cyl(4.6, 0.8, 0.6, (150, 100, 55)))                 # base de galleta
    parts.append(cyl(4.5, 3.4, 1.4, (250, 238, 205), rough=0.6))     # crema
    parts.append(cyl(4.1, 0.4, 4.8, (170, 25, 45), rough=0.3))       # frutos rojos
    for _ in range(6):  # arándanos
        a = random.uniform(0, 2 * math.pi); d = random.uniform(0.5, 3)
        parts.append(blob(0.55, 1.0, [d * math.cos(a), d * math.sin(a), 5.6], (50, 40, 110), rough=0.3))
    return parts


DISHES = {
    "hamburguesa": burger,
    "pizza": pizza,
    "sushi": sushi,
    "pasta": pasta,
    "postre": cheesecake,
}

Z_UP_TO_Y_UP = trimesh.transformations.rotation_matrix(-math.pi / 2, [1, 0, 0])


def main(out_dir: str):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    for name, build in DISHES.items():
        scene = trimesh.Scene()
        for i, part in enumerate(build()):
            part.apply_transform(Z_UP_TO_Y_UP)
            scene.add_geometry(part, geom_name=f"{name}_{i}")
        path = out / f"{name}.glb"
        scene.export(path)
        ext = scene.extents / CM
        print(f"{path.name}: {path.stat().st_size / 1024:.0f} KB · "
              f"{ext[0]:.1f} × {ext[2]:.1f} cm de base, {ext[1]:.1f} cm de alto")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "apps/carta-lab/models")
