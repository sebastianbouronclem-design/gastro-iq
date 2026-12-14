"""Gastro IQ · 3D desde una foto con TripoSR (Tripo AI y Stability AI, licencia MIT).

Uso (lo llama gastro-worker.mjs; no hace falta usarlo a mano):
  python generar.py --comprobar                      comprueba GPU y modelos descargados (JSON)
  python generar.py --descargar                      descarga los modelos (una vez, ~2 GB)
  python generar.py --entrada foto.jpg [foto2.jpg ...] --salida plato.glb [--resolucion 256]
      con varias fotos (o fotogramas de un vídeo) elige la mejor: plato entero, centrado y nítido

Pasos: quita el fondo de la foto (rembg), TripoSR reconstruye la forma, se extrae la malla con
colores por vértice, se queda la pieza principal y se exporta en GLB con +Y hacia arriba.
El servidor de Gastro IQ la escala después al tamaño real del plato.
"""
import argparse
import json
import os
import sys
import time
import warnings

warnings.filterwarnings("ignore")  # avisos internos de PyTorch/transformers que no afectan al resultado

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
# Modelos dentro de esta carpeta (no en el perfil del usuario), para que todo quede junto.
os.environ.setdefault("HF_HOME", os.path.join(HERE, "modelos"))
os.environ.setdefault("U2NET_HOME", os.path.join(HERE, "modelos", "u2net"))
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")

MODEL_REPO = "stabilityai/TripoSR"
DINO_REPO = "facebook/dino-vitb16"


def log(msg):
    print(f"[ia] {msg}", flush=True)


def comprobar():
    out = {"python": sys.version.split()[0]}
    try:
        import torch

        out["torch"] = torch.__version__
        out["cuda"] = bool(torch.cuda.is_available())
        if out["cuda"]:
            props = torch.cuda.get_device_properties(0)
            out["gpu"] = props.name
            out["vram_gb"] = round(props.total_memory / 1024**3, 1)
    except Exception as err:  # noqa: BLE001
        out["error"] = f"No se pudo cargar PyTorch: {err}"
    try:
        from huggingface_hub import try_to_load_from_cache

        out["modelo"] = all(
            isinstance(try_to_load_from_cache(MODEL_REPO, f), str) for f in ("config.yaml", "model.ckpt")
        ) and isinstance(try_to_load_from_cache(DINO_REPO, "config.json"), str)
    except Exception:  # noqa: BLE001
        out["modelo"] = False
    out["quitar_fondo"] = os.path.exists(os.path.join(os.environ["U2NET_HOME"], "u2net.onnx"))
    print(json.dumps(out), flush=True)
    return 0 if out.get("torch") and out.get("modelo") and out.get("quitar_fondo") else 1


def descargar():
    from huggingface_hub import hf_hub_download

    log("Descargando TripoSR (~1,7 GB, solo la primera vez)...")
    for f in ("config.yaml", "model.ckpt"):
        hf_hub_download(MODEL_REPO, f)
    hf_hub_download(DINO_REPO, "config.json")
    log("Descargando el modelo para quitar el fondo (~170 MB)...")
    import rembg

    rembg.new_session("u2net")
    log("Modelos listos.")
    return 0


def nivelar(mesh, np, trimesh):
    """Pone el plato recto: la foto suele tomarse desde arriba en ángulo y TripoSR lo reconstruye inclinado.
    El eje de menor extensión de un plato es la vertical; solo se corrige si está cerca de +Y (< 40°)
    y el objeto es claramente más ancho que alto (así no se tumba un vaso o una copa)."""
    pts, _ = trimesh.sample.sample_surface(mesh, 20000, seed=1)
    w, v = np.linalg.eigh(np.cov((pts - pts.mean(0)).T))
    up = v[:, 0] if v[1, 0] >= 0 else -v[:, 0]
    ang = float(np.degrees(np.arccos(np.clip(up[1], -1, 1))))
    if ang < 40 and w[0] < 0.6 * w[1]:
        mesh.apply_transform(trimesh.geometry.align_vectors(up, [0, 1, 0]))
        return ang
    return 0.0


def limpiar_manchas(mesh, np):
    """Vértices sueltos mucho más oscuros que sus vecinos (restos del fondo): toman el color de alrededor."""
    vc = np.asarray(mesh.visual.vertex_colors).astype(np.float64)
    lumw = np.array([0.2126, 0.7152, 0.0722]) / 255.0
    for _ in range(2):
        media = np.array([vc[n, :3].mean(0) if len(n) else vc[i, :3] for i, n in enumerate(mesh.vertex_neighbors)])
        malos = (vc[:, :3] @ lumw) < (media @ lumw) * 0.5
        vc[malos, :3] = media[malos]
    mesh.visual.vertex_colors = vc.astype(np.uint8)


def colores_lineales(mesh, np):
    """glTF guarda los colores por vértice en espacio lineal; sin esto se ven pálidos."""
    vc = np.asarray(mesh.visual.vertex_colors).astype(np.float64)
    c = vc[:, :3] / 255.0
    vc[:, :3] = np.round(np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4) * 255.0)
    mesh.visual.vertex_colors = vc.astype(np.uint8)


def elegir_mejor(rutas, session, np, rembg, Image):
    """Puntúa cada foto: nitidez del plato (varianza del laplaciano dentro de la máscara) × tamaño
    razonable en el encuadre × penalización si el plato toca el borde (está cortado)."""
    mejores = []
    for i, ruta in enumerate(rutas):
        img = Image.open(ruta).convert("RGB")
        img.thumbnail((512, 512))
        mask = np.asarray(rembg.remove(img, session=session, only_mask=True), dtype=np.float32) / 255.0
        on = mask > 0.5
        if on.sum() < 50:
            mejores.append((0.0, i))
            continue
        h, w = on.shape
        ys, xs = np.nonzero(on)
        corta = xs.min() <= 2 or ys.min() <= 2 or xs.max() >= w - 3 or ys.max() >= h - 3
        g = np.asarray(img.convert("L"), dtype=np.float32)
        lap = g[1:-1, 2:] + g[1:-1, :-2] + g[2:, 1:-1] + g[:-2, 1:-1] - 4 * g[1:-1, 1:-1]
        nitidez = float(lap[on[1:-1, 1:-1]].var())
        area = float(on.mean())
        encuadre = max(0.1, 1 - abs(area - 0.35) / 0.35)
        mejores.append((nitidez * encuadre * (0.4 if corta else 1.0), i))
    mejores.sort(reverse=True)
    return mejores[0][1]


def generar(entradas, salida, resolucion):
    import numpy as np
    import rembg
    import torch
    import trimesh
    from PIL import Image

    from tsr.system import TSR
    from tsr.utils import remove_background, resize_foreground, to_gradio_3d_orientation

    os.environ.setdefault("HF_HUB_OFFLINE", "1")  # ya descargado: no hace falta internet
    t0 = time.time()
    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    if device == "cpu":
        log("AVISO: no se detecta la GPU NVIDIA; con el procesador tardará varios minutos.")

    log("Cargando TripoSR...")
    model = TSR.from_pretrained(MODEL_REPO, config_name="config.yaml", weight_name="model.ckpt")
    model.renderer.set_chunk_size(8192)
    model.to(device)

    session = rembg.new_session("u2net")
    elegida = 0
    if len(entradas) > 1:
        log(f"Eligiendo la mejor de {len(entradas)} fotos...")
        elegida = elegir_mejor(entradas, session, np, rembg, Image)
        log(f"Elegida la foto {elegida + 1}")
    log("Quitando el fondo de la foto...")
    image = remove_background(Image.open(entradas[elegida]).convert("RGB"), session)
    image = resize_foreground(image, 0.85)
    arr = np.array(image).astype(np.float32) / 255.0
    arr = arr[:, :, :3] * arr[:, :, 3:4] + (1 - arr[:, :, 3:4]) * 0.5
    image = Image.fromarray((arr * 255.0).astype(np.uint8))
    image.save(os.path.join(os.path.dirname(os.path.abspath(salida)), "entrada-sin-fondo.png"))

    log("Reconstruyendo en 3D...")
    with torch.no_grad():
        scene_codes = model([image], device=device)
    mesh = model.extract_mesh(scene_codes, True, resolution=resolucion)[0]

    # Se queda la pieza más grande (quita restos sueltos) y se orienta con +Y hacia arriba.
    parts = mesh.split(only_watertight=False)
    if len(parts) > 1:
        mesh = max(parts, key=lambda m: len(m.faces))
    mesh = to_gradio_3d_orientation(mesh)
    # Suavizado ligero que conserva el volumen: quita los «escalones» y picos de la reconstrucción.
    colors = np.asarray(mesh.visual.vertex_colors).copy()
    trimesh.smoothing.filter_taubin(mesh, lamb=0.5, nu=-0.53, iterations=10)
    mesh.visual.vertex_colors = colors
    angulo = nivelar(mesh, np, trimesh)
    if angulo:
        log(f"Plato enderezado {angulo:.0f}°")
    limpiar_manchas(mesh, np)
    colores_lineales(mesh, np)
    trimesh.repair.fix_normals(mesh)
    if len(mesh.faces) < 100:
        raise RuntimeError("La IA no encontró un plato claro en la foto. Prueba con una foto del plato entero, de frente y con buena luz.")
    mesh.export(salida)
    log(f"Listo en {time.time() - t0:.0f} s: {len(mesh.faces):,} triángulos".replace(",", "."))
    print(f"ELEGIDA={elegida}", flush=True)  # el programa de Gastro IQ la usa como foto del plato
    return 0


def main():
    p = argparse.ArgumentParser(description="Gastro IQ: 3D desde una foto con TripoSR")
    p.add_argument("--comprobar", action="store_true")
    p.add_argument("--descargar", action="store_true")
    p.add_argument("--entrada", nargs="+")
    p.add_argument("--salida")
    p.add_argument("--resolucion", type=int, default=256)
    a = p.parse_args()
    if a.comprobar:
        return comprobar()
    if a.descargar:
        return descargar()
    if not a.entrada or not a.salida:
        p.error("faltan --entrada y --salida")
    try:
        return generar(a.entrada, a.salida, a.resolucion)
    except Exception as err:  # noqa: BLE001
        print(f"ERROR: {err}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
