"""Gastro IQ · 3D desde una foto con TripoSR (Tripo AI y Stability AI, licencia MIT).

Uso (lo llama gastro-worker.mjs; no hace falta usarlo a mano):
  python generar.py --comprobar                      comprueba GPU y modelos descargados (JSON)
  python generar.py --descargar                      descarga los modelos (una vez, ~2 GB)
  python generar.py --entrada foto.jpg --salida plato.glb [--resolucion 256]

Pasos: quita el fondo de la foto (rembg), TripoSR reconstruye la forma, se extrae la malla con
colores por vértice, se queda la pieza principal y se exporta en GLB con +Y hacia arriba.
El servidor de Gastro IQ la escala después al tamaño real del plato.
"""
import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
# Modelos dentro de esta carpeta (no en el perfil del usuario), para que todo quede junto.
os.environ.setdefault("HF_HOME", os.path.join(HERE, "modelos"))
os.environ.setdefault("U2NET_HOME", os.path.join(HERE, "modelos", "u2net"))
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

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


def generar(entrada, salida, resolucion):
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

    log("Quitando el fondo de la foto...")
    session = rembg.new_session("u2net")
    image = remove_background(Image.open(entrada).convert("RGB"), session)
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
    trimesh.repair.fix_normals(mesh)
    if len(mesh.faces) < 100:
        raise RuntimeError("La IA no encontró un plato claro en la foto. Prueba con una foto del plato entero, de frente y con buena luz.")
    mesh.export(salida)
    log(f"Listo en {time.time() - t0:.0f} s: {len(mesh.faces):,} triángulos".replace(",", "."))
    return 0


def main():
    p = argparse.ArgumentParser(description="Gastro IQ: 3D desde una foto con TripoSR")
    p.add_argument("--comprobar", action="store_true")
    p.add_argument("--descargar", action="store_true")
    p.add_argument("--entrada")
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
