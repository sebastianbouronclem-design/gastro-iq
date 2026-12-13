# Motor 3D local de Gastro IQ

Convierte en modelos 3D, **gratis y en tu ordenador**, los platos que grabas desde el panel de Gastro IQ.

```
Panel (móvil): pulsas «3D» en un plato → grabas una vuelta → «Enviar a mi ordenador (gratis)»
        │  las fotos esperan en la base de datos
        ▼
Tu ordenador (este programa): recoge la grabación → Meshroom → GLB ligero → lo sube
        │
        ▼
Gastro IQ: ajusta el modelo al tamaño real del plato y lo pone en la carta. Borra las fotos.
```

## Requisitos

- Windows 10/11 (o Linux) con **tarjeta gráfica NVIDIA** y sus drivers actualizados. Meshroom necesita CUDA para la reconstrucción densa.
- Unos 10 GB libres.
- Conexión a internet.

## Instalación (una vez, ~20 minutos)

1. **Node.js:** instala la versión LTS desde https://nodejs.org (siguiente, siguiente…).
2. **Meshroom:** descárgalo desde https://alicevision.org/#meshroom y descomprímelo, por ejemplo en `C:\Meshroom`. Dentro está `meshroom_batch.exe`. Meshroom es gratuito y de código abierto (licencia MPL-2.0).
3. **Gastro IQ:** en https://github.com/sebastianbouronclem-design/gastro-iq pulsa **Code → Download ZIP** y descomprímelo, por ejemplo en `C:\GastroIQ`.
4. Abre `C:\GastroIQ\workers\reconstruction` y haz **doble clic en `instalar.bat`**.
5. En el panel de Gastro IQ: **Ajustes y QR → Mi ordenador → Generar clave del ordenador**. Copia la clave.
6. Abre el archivo `.env` de esta carpeta con el Bloc de notas y rellena:
   ```
   GASTRO_WORKER_TOKEN=giq-w-…(la clave)
   MESHROOM_BATCH=C:\Meshroom\meshroom_batch.exe
   ```
7. **Doble clic en `probar.bat`.** Debe decir «Conexión con Gastro IQ correcta» y «Meshroom encontrado». En el panel verás *Mi ordenador: Conectado ahora*. Esta prueba no toca ningún plato.

## Uso

- **Doble clic en `iniciar.bat`** y deja la ventana abierta. Cada 20 segundos mira si hay grabaciones nuevas.
- En el panel, pulsa **3D** en un plato, mide el plato, graba una vuelta completa y elige **Mi ordenador (gratis)**.
- Cada plato tarda normalmente **entre 10 y 40 minutos**, según la tarjeta y el número de fotos. Verás el progreso de Meshroom en la ventana.
- Si el ordenador está apagado, las grabaciones esperan en cola. Si se apaga a mitad de un plato, a las 3 horas el plato vuelve a la cola.

## Si algo sale mal

| Qué pasa | Qué hacer |
| --- | --- |
| El modelo sale tumbado o boca abajo | En el panel, *Editar → Modelo 3D → «Está tumbado» / «Está boca abajo»*. Si pasa siempre, pon `MODEL_UP=z` en `.env` |
| «Meshroom no generó ningún modelo» | Pocas fotos útiles: graba con más luz, sin mover el plato y con una vuelta completa a dos alturas |
| Meshroom falla con un error de CUDA | Actualiza los drivers de NVIDIA |
| «Gastro IQ rechaza la clave del ordenador» | Genera una clave nueva en el panel y cámbiala en `.env` |
| Quieres revisar un escaneo | Pon `KEEP_FILES=1` en `.env`: se conservan las fotos y la salida de Meshroom en la carpeta de trabajo |

## Para desarrolladores

- `node gastro-worker.mjs --una-vez` procesa como mucho un escaneo y termina.
- `--modelo-ejemplo` no ejecuta Meshroom y entrega un modelo de ejemplo (prueba de extremo a extremo sin GPU).
- `test/fake-meshroom.mjs` simula `meshroom_batch` (OBJ texturizado de ~300.000 triángulos): `MESHROOM_BATCH=<ruta a node>` y `MESHROOM_ARGS=<ruta absoluta>/test/fake-meshroom.mjs -i {input} -o {output}`.
- Otro motor de fotogrametría: cambia `MESHROOM_BATCH` y `MESHROOM_ARGS` (marcadores `{input}`, `{output}`, `{cache}`); el programa busca el primer `.obj` de la salida.
