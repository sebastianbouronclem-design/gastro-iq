# Motor 3D local de Gastro IQ

Crea, **gratis y en tu ordenador**, el 3D de los platos de tu carta.

```
Panel (móvil u ordenador): pulsas «3D» en un plato → «Hacer foto» o «Fotos o vídeo»
        │  (se sube y se procesa sola; al añadir un plato con foto también se pide solo)
        ▼
Tu ordenador (este programa): recoge la foto → IA TripoSR → modelo 3D ligero → lo sube
        │
        ▼
Gastro IQ: lo ajusta al tamaño real del plato y lo pone en la carta (marcado «3D creado con IA»).
```

La IA es **TripoSR** (Tripo AI y Stability AI, licencia MIT: uso comercial permitido). Con una tarjeta NVIDIA tarda unos segundos por plato. La parte que no se ve en la foto la deduce la IA: el resultado es convincente, pero no exacto.

## Requisitos

- Windows 10/11 con **tarjeta gráfica NVIDIA** y drivers actualizados (sin ella también funciona, pero tarda minutos).
- **Node.js** LTS (https://nodejs.org).
- Unos 8 GB libres y conexión a internet para la instalación.

## Instalación (una vez)

1. Copia esta carpeta al ordenador (por ejemplo `Descargas\GastroIQ`).
2. **Doble clic en `instalar.bat`.** Instala el programa, Python, la IA (PyTorch con CUDA) y descarga los modelos. Son unos 5 GB: puede tardar 20-40 minutos. Si se corta, vuelve a abrirlo; continúa donde se quedó.
3. En el panel: **Ajustes y QR → Mi ordenador → Generar clave del ordenador**. Copia la clave.
4. Abre el archivo `.env` de esta carpeta con el Bloc de notas y pégala en `GASTRO_WORKER_TOKEN=`. Guarda.
5. **Doble clic en `probar.bat`.** Debe decir «Conexión correcta», «IA instalada», el nombre de tu tarjeta NVIDIA y «Modelos de IA descargados».

## Uso

- **Doble clic en `iniciar.bat`** y deja la ventana abierta.
- En el panel, pulsa **3D** en un plato y elige **Hacer foto** (cámara) o **Fotos o vídeo** (galería o archivos: una foto, varias o un vídeo dando una vuelta). Se sube y se procesa sola; no hay que escribir medidas.
- Con varias fotos o un vídeo (se sacan hasta 12 fotogramas), la IA elige la mejor (plato entero, centrado y nítido), crea el 3D con ella y esa imagen pasa a ser la foto del plato.
- Tamaño para la realidad aumentada: el que ya tenga el plato o «Normal» (26 cm). Se puede cambiar con un toque (Pequeño 18 · Normal 26 · Grande 30 cm).
- Al añadir un plato nuevo con foto, el 3D se pide solo.
- Si el ordenador está apagado, los trabajos esperan en cola.

## Consejos para la foto

- El plato **entero**, de frente y un poco desde arriba (unos 30-45°), con buena luz y sin flash.
- Fondo despejado: la IA quita el fondo, pero funciona mejor si el plato destaca.
- Si el 3D sale tumbado: *Editar → Modelo 3D → «Está tumbado» / «Está boca abajo»*.

## Si algo sale mal

| Qué pasa | Qué hacer |
| --- | --- |
| `probar.bat`: «No se detecta la tarjeta NVIDIA» | Actualiza los drivers de NVIDIA (app NVIDIA o nvidia.com) y vuelve a probar |
| `instalar.bat` falla a mitad | Revisa la conexión y ábrelo de nuevo: no repite lo ya instalado |
| «La IA no encontró un plato claro en la foto» | Otra foto con el plato entero, más luz y fondo más limpio |
| «Gastro IQ rechaza la clave del ordenador» | Genera una clave nueva en el panel y cámbiala en `.env` |

## Opcional: Meshroom (grabar una vuelta)

Más fiel pero mucho más pesado (descarga de unos 10 GB y 10-40 minutos por plato). Descomprime Meshroom fuera de *Archivos de programa* y pon la ruta de `meshroom_batch.exe` en `MESHROOM_BATCH` dentro de `.env`. En el panel aparece como «grabar una vuelta al plato (avanzado)».

## Para desarrolladores

- `node gastro-worker.mjs --prueba` comprueba conexión, IA y GPU; `--una-vez` procesa como mucho un trabajo; `--modelo-ejemplo` entrega un modelo de ejemplo sin IA.
- `ia/generar.py` envuelve TripoSR (`ia/tsr`, copia del código oficial con licencia MIT; `torchmcubes` sustituido por scikit-image para no compilar nada en Windows).
- `ia/requirements-windows.txt` fija versiones con paquetes precompilados para Windows y Python 3.11. PyTorch 2.5.1 con CUDA 12.4 se instala desde download.pytorch.org.
- `IA_PYTHON` / `IA_SCRIPT` permiten usar otro Python o un script simulado en pruebas.
