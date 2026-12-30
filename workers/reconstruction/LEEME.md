# Motor 3D local de Gastro IQ

Crea, **gratis y en tu ordenador**, el 3D de los platos de tu carta.

```
Panel del restaurante (móvil): «Escanear» → plato sobre el tapete → 64 fotos solas
        │  (se suben mientras se hacen)
        ▼
Tu ordenador (este programa):
   · RealityScan (o COLMAP) → tapete: tamaño y mesa exactos → borde del plato medido y limpio
     → textura de las fotos → nota de parecido con las fotos → modelo ligero
   · una sola foto → IA TripoSR → modelo aproximado
        ▼
Gastro IQ: llega como borrador y el restaurante lo aprueba en su panel («3D creado con IA» solo si es de IA).
```

- **3D real: COLMAP 4** (licencia BSD). Reconstruye el plato tal como es a partir de 20-60 imágenes de una vuelta alrededor. Con la RTX 3070: unos 14 minutos con 40 imágenes (medido).
- **IA: TripoSR** (Tripo AI y Stability AI, licencia MIT). Unos segundos, pero la parte que no se ve la deduce: convincente, no exacto.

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

- **Abre «Gastro IQ Motor»** (acceso directo en el escritorio y en el menú Inicio; lo crea `instalar.bat`, o `crear-acceso.bat` por separado). Se abre una ventana de app con:
  - **Peticiones**: lo que llega desde el panel (plato, foto, tipo, cuánto lleva esperando) y un botón **Procesar** en cada una (o **Procesar todas**).
  - **En proceso**: barra de progreso, paso actual y **Registro** completo.
  - **Para revisar**: el modelo en 3D (gíralo con el ratón) y **Publicar en la carta**, **Repetir con IA**, **Devolver a la cola** o **Descartar** (el panel pedirá escanear de nuevo).
  - **Historial** de los últimos 7 días.
  - Interruptores **Procesar la cola solo** y **Entregar sin revisar** (apagados por defecto). Con los dos encendidos trabaja sin nadie delante: entrega al restaurante lo que se parece a las fotos (60 o más) y devuelve con el motivo lo que no.
  - **Horario**: de 7 a 24 h de Lima consulta la cola; fuera, cada 30 minutos. Se cambia en `.env` con `HORARIO=7-24` y `ZONA_HORARIA=America/Lima` (`HORARIO=0-24` lo quita).
  - Hace una **copia de seguridad diaria** de todos los restaurantes en `Gastro IQ copias`, en tu carpeta de usuario (Ajustes → Copiar ahora). No la borres ni la compartas: contiene correos.
  - Guarda las fotos de los últimos 60 trabajos (`HISTORIAL=60`), unos 4 GB, para rehacerlos cuando el motor mejore.
  - Cerrar la ventana no detiene el motor: sigue trabajando en segundo plano. Para pararlo, **Apagar motor**. Volver a abrir el acceso directo muestra la misma ventana. El registro técnico queda en `app.log`.
  - La app solo escucha en este ordenador (127.0.0.1:4545). Un trabajo pendiente de revisar sigue reservado mientras la app está abierta; si pasan 3 horas sin ella, vuelve a la cola.
- Alternativa sin ventana de control: **doble clic en `iniciar.bat`** (procesa y publica todo sin revisión) y deja la ventana abierta.
- En el panel, pulsa **3D** en un plato y elige **Grabar vídeo** (cámara) o **Subir vídeo o fotos**. Se sube y se procesa sola; no hay que escribir medidas.
- De un vídeo se sacan unas 2 imágenes por segundo (hasta 48, a 1440 px) y se van subiendo por tandas mientras se sacan: un vídeo de 30 s queda subido en segundos con buena conexión.
- Con menos de 20 imágenes, la IA elige la mejor (plato entero, centrado y nítido) y esa imagen pasa a ser la foto del plato.
- Tamaño para la realidad aumentada: el que ya tenga el plato o «Normal» (26 cm). Se puede cambiar con un toque (Pequeño 18 · Normal 26 · Grande 30 cm).
- Al añadir un plato nuevo con foto, el 3D se pide solo.
- Si el ordenador está apagado, los trabajos esperan en cola.

## Consejos para el vídeo

- Plato quieto sobre la mesa, buena luz y sin flash. Una vuelta completa y lenta (unos 30 s), a 40-60 cm y un poco desde arriba.
- Que se vea siempre el plato entero; no lo tapes con la mano ni uses zoom.
- Evita superficies muy brillantes o reflejos fuertes: la fotogrametría necesita detalle que se repita en varias imágenes.

## Consejos para la foto (IA)

- El plato **entero**, de frente y un poco desde arriba (unos 30-45°), con buena luz y sin flash.
- Fondo despejado: la IA quita el fondo, pero funciona mejor si el plato destaca.
- Si el 3D sale tumbado: *Editar → Modelo 3D → «Está tumbado» / «Está boca abajo»*.

## Si algo sale mal

| Qué pasa | Qué hacer |
| --- | --- |
| `probar.bat`: «No se detecta la tarjeta NVIDIA» | Actualiza los drivers de NVIDIA (app NVIDIA o nvidia.com) y vuelve a probar |
| `instalar.bat` falla a mitad | Revisa la conexión y ábrelo de nuevo: no repite lo ya instalado |
| «La IA no encontró un plato claro en la foto» | Otra foto con el plato entero, más luz y fondo más limpio |
| «No se pudo situar la cámara en las fotos» o el 3D real falla | Se hace con IA automáticamente; para el 3D real, graba otra vuelta más lenta y con más luz |
| «No se distingue el plato de la mesa» | Graba más cerca, con el plato entero en el encuadre y una mesa que no sea del mismo color |
| «Gastro IQ rechaza la clave del ordenador» | Genera una clave nueva en el panel y cámbiala en `.env` |

## Opcional: Meshroom (grabar una vuelta)

Más fiel pero mucho más pesado (descarga de unos 10 GB y 10-40 minutos por plato). Descomprime Meshroom fuera de *Archivos de programa* y pon la ruta de `meshroom_batch.exe` en `MESHROOM_BATCH` dentro de `.env`. En el panel aparece como «grabar una vuelta al plato (avanzado)».

## Para desarrolladores

- `node gastro-worker.mjs --prueba` comprueba conexión, IA y GPU; `--una-vez` procesa como mucho un trabajo; `--modelo-ejemplo` entrega un modelo de ejemplo sin IA.
- `probar-real.bat` reconstruye las fotos de `prueba-real\fotos` sin pasar por el panel y deja `prueba-real\resultado.glb`.
- **RealityScan (recomendado)**: instálalo desde el Epic Games Launcher → Unreal Engine → RealityScan → Instalar (gratis con menos de 1 M$ de facturación; aceptas su licencia). Ábrelo una vez para que quede activado. El programa lo detecta solo (`C:\Program Files\Epic Games\RealityScan*`) o con `REALITYSCAN=` en `.env`, y lo usa sin ventana. Si falla, usa COLMAP. Para comparar con las mismas fotos: `probar-real.bat` (RealityScan) y `probar-real-colmap.bat`.
- El plato se completa por simetría: los anillos planos del plato donde no salieron puntos (zonas blancas o brillantes) se rellenan a su altura antes de crear la superficie; dentro de la comida no se inventa nada.
- La app guarda en la carpeta `Gastro IQ escaneos` de tu usuario las fotos, el modelo y el registro de los últimos 60 trabajos (`HISTORIAL_DIR` cambia el sitio). Sin esas fotos no se puede completar ni volver a calcular un 3D.
- Proceso del 3D real: COLMAP sitúa las cámaras y calcula la nube densa → `ia/limpiar_escena.py --modo puntos` encuentra la mesa (con su ruido real), el centro del plato (donde miran las cámaras) y su borde (perfil de alturas), y deja solo el plato con un anillo de mesa → superficie Poisson solo del plato (todo el detalle va al plato) → `--modo malla` quita la mesa y los restos → textura solo del plato, a la resolución de las fotos (hasta 2000 px) → `--modo final` lo endereza → GLB **sin iluminar** (KHR_materials_unlit), porque la textura ya trae la luz real de las fotos.
- Ajustes en `.env` (opcionales): `DENSO_MAX` (1200, profundidad), `FOTO_MAX` (2000, fotos para la textura), `POISSON_DEPTH` (10), `CARAS_TEXTURA` (300000).
- `ia/generar.py` envuelve TripoSR (`ia/tsr`, copia del código oficial con licencia MIT; `torchmcubes` sustituido por scikit-image para no compilar nada en Windows).
- `ia/requirements-windows.txt` fija versiones con paquetes precompilados para Windows y Python 3.11. PyTorch 2.5.1 con CUDA 12.4 se instala desde download.pytorch.org.
- `IA_PYTHON` / `IA_SCRIPT` permiten usar otro Python o un script simulado en pruebas.
