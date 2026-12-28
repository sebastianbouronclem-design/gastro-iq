# Gastro IQ

Carta digital por QR para restaurantes, con cada plato en 3D y en realidad aumentada (AR) a tamaño real. Sin app ni registro para el comensal.

Este repositorio está en la **Fase 0 — Laboratorio 3D y AR**: una carta de prueba para validar que los platos se ven bien en 3D y en AR en móviles reales, con un servidor de laboratorio de un solo restaurante donde se suben los platos, sus fotos y sus modelos 3D. El plan completo está en *Gastro IQ — Master Development Plan v2.1* y el estado en [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md).

## Estructura

```
apps/carta-lab/        Carta (HTML + JS sin build); en el servidor lee los platos de la base de datos
  index.html           Carta: categorías y platos
  plato.html           Ficha del plato: visor 3D + botón «Ver en mi mesa» (AR)
  guia.html            Guía para escanear un plato con el móvil
  restaurantes.html    Página para restaurantes con cuestionario (validación comercial)
  menu.json            Datos de demostración (en el servidor, /menu.json sale de la base de datos)
  models/*.glb         Modelos 3D en metros, base en el suelo (y = 0)
  tapete/              Tapete de escaneo en PDF (A2, dos A3, A3) y sus datos
  privacidad.html      Página de privacidad
  posters/*.webp       Imagen de cada plato (miniatura y respaldo si falla el 3D)
  vendor/              Model Viewer (Google, open source), servido desde el propio sitio
tools/
  make-tapete.py       Genera el tapete de escaneo con marcadores
  prepare-model.mjs    Prepara un escaneo: escala real, centrado, optimización para móvil
  make-posters.mjs     Genera las imágenes de los platos a partir de los modelos
  make-placeholders.py Genera los 5 modelos provisionales
  qr.mjs               Genera el QR de la carta o de una mesa
apps/server/           Servidor de laboratorio (Node + Express + PostgreSQL)
  app.mjs, server.mjs  Montaje de la aplicación, arranque y apagado
  rutas/               Qué se puede pedir y con qué permiso
  lib/                 Las reglas, por áreas: base, acceso, carta, modelos3d, servicio
  public/panel/        Panel del restaurante: platos, fotos, modelos 3D, estadísticas, QR
  test/                Pruebas de la API (PGlite en memoria)
workers/reconstruction/ Motor 3D local (Node + Meshroom) para el ordenador del propietario
  gastro-worker.mjs    Recoge grabaciones, ejecuta Meshroom, convierte y sube el GLB
  LEEME.md             Instalación en Windows (instalar.bat, probar.bat, iniciar.bat)
notebooks/
  triposr_colab.ipynb  Modelo 3D desde una foto con TripoSR en Google Colab (gratis)
docs/
  PROJECT_STATUS.md    Estado de la fase y próximos pasos
  ARQUITECTURA.md      Mapa del servidor, permisos, datos guardados y límites
  ACCESO.md            Acceso con Google, envíos, avisos y copias de seguridad (y cómo restaurarlas)
  3D_ENGINE.md         Vías de captura, guía de escaneo y tabla comparativa
.github/workflows/     Pruebas en cada cambio y publicación en GitHub Pages
```

## Probar en local

Necesitas Node 22+ y Python 3.

```bash
cd apps/carta-lab
python3 -m http.server 8000
# abre http://localhost:8000  (añade ?mesa=4 para simular el QR de una mesa)
```

En el ordenador verás el visor 3D. La AR solo aparece en móviles compatibles y con HTTPS, así que para probarla hay que publicar (siguiente apartado).

## Servidor y panel (subir platos, fotos y modelos)

En producción corre gratis en **Render** (servicio web) con la base de datos en **Neon** (PostgreSQL). Las fotos y modelos se guardan en la base de datos.

| Ruta | Qué es |
| --- | --- |
| `/` | Carta pública con los platos publicados (`?mesa=4` para el QR de una mesa) |
| `/panel/` | Panel con contraseña: añadir, editar, ocultar y borrar platos; foto con la cámara o de la galería; modelo GLB; estadísticas; cuestionarios; QR por mesa |
| `/guia.html` | Guía de escaneo |
| `/restaurantes.html` | Página y cuestionario para restaurantes |

**Quién puede hacer qué**

- **Quien escanea el QR** solo ve la carta: no hay botones de edición y la API de administración rechaza cualquier cambio sin sesión.
- **El propietario** entra una vez en `/panel/` desde su móvil (la sesión dura 90 días). A partir de ahí, al abrir la carta ve una barra «Modo edición» con *Añadir plato*, y en cada plato *Editar* y *Ocultar*. Sus visitas no cuentan en las estadísticas.

**Contraseña.** La crea el propio propietario con un enlace de activación de un solo uso (`/panel/#codigo=…`). Para generar uno nuevo (primera vez o contraseña olvidada; anula la anterior):

```bash
cd apps/server && DATABASE_URL="postgres://…" PUBLIC_URL=https://gastro-iq.onrender.com node scripts/setup-code.mjs
```

Después se puede cambiar en *Panel → Ajustes y QR*. Alternativa: fijarla con la variable `ADMIN_PASSWORD` en el servidor (tiene prioridad).

Variables de entorno: `DATABASE_URL` (Neon), `SESSION_SECRET` (secreto aleatorio), `PUBLIC_URL` (opcional, para los QR), `ADMIN_PASSWORD` (opcional), `GOOGLE_CLIENT_ID` (opcional: activa el acceso con Google; ver [`docs/ACCESO.md`](docs/ACCESO.md)), `DB_MAX_MB` (opcional: tamaño máximo de la base de datos si no es Neon).

Al subir un modelo se exige la medida real (diámetro o lado mayor, en cm): el servidor lo orienta, lo escala a tamaño real, lo apoya en el suelo y lo optimiza (texturas WebP, máximo 8 MB). Las fotos se reducen a 1200 px en WebP y se les quitan los metadatos (GPS incluido).

En local, sin base de datos externa:

```bash
cd apps/server && npm install
npm run dev     # http://localhost:3000 · panel en /panel/ con contraseña «dev» (fijada con ADMIN_PASSWORD)
npm test        # pruebas de la API
```

En el plan gratuito de Render el servicio se duerme tras unos 15 minutos sin visitas: la primera visita después tarda alrededor de un minuto en responder.

## Acceso al panel y equipo

- Cada persona entra con **su correo y su contraseña**. La sesión dura 90 días en cada dispositivo.
- **Primer propietario:** enlace de activación de un solo uso (`cd apps/server && DATABASE_URL=… node scripts/setup-code.mjs`). El mismo script sirve para recuperar la cuenta si el propietario olvida la contraseña. Si se venía de la versión con contraseña única, el primero que entra con su correo y esa contraseña pasa a ser el propietario.
- **Equipo** (*Ajustes y QR → Equipo*, solo propietarios): se crea un enlace de invitación (un solo uso, 7 días) que se comparte por WhatsApp, por correo o en mano; no se envían correos automáticos (presupuesto 0 €). Quien lo abre crea su contraseña. Desde ahí se restablece la contraseña de alguien, se le da o se le quita la gestión del equipo, o se le quita el acceso.
- Cambiar la contraseña, restablecerla o quitar el acceso **cierra las sesiones abiertas** de esa persona en todos sus dispositivos. Siempre queda al menos un propietario.
- Los intentos fallidos de inicio de sesión se limitan (10 cada 15 minutos por conexión); los correctos no cuentan, para que un equipo en la misma Wi-Fi no se bloquee.
- La **clave del ordenador** (motor 3D) es una sola para todo el restaurante: cualquiera que escanee desde el panel manda el trabajo a esa laptop.

## Diseño de la carta

En *Panel → Diseño* el restaurante elige cómo se ve su carta, con vista previa en vivo (carta y ficha de un plato) antes de guardar:

- **Estilos listos:** Clásico, Moderno, Bistró, Tapas, Elegante oscuro y Fresco. Cada uno combina letra, colores, esquinas y movimiento.
- **Letra:** 12 opciones para títulos y 9 para textos (las decorativas, como Bebas Neue o Playfair Display, solo para títulos). Están alojadas en `apps/carta-lab/fonts` con licencia SIL OFL 1.1 (`fonts/licencias`); no se cargan desde Google, así no se envía la IP del cliente a terceros. Solo se descargan las dos elegidas.
- **Colores:** fondo, tarjetas, texto y color principal. El panel calcula el contraste: si un texto quedaría ilegible (menos de 4,5:1, WCAG AA) no deja guardar y ofrece ajustarlo solo. Los tonos secundarios, bordes, alérgenos y el texto de los botones se derivan con contraste suficiente.
- **Esquinas** (rectas, suaves, redondas) y **movimiento al cargar** (ninguno, suave, vivo): esqueleto mientras carga, platos que aparecen escalonados, fotos que se revelan y el modelo 3D que gira unos segundos al cargar. Si el móvil tiene «reducir movimiento», no se anima nada.
- **Logo** (PNG transparente, JPG o WebP; se guarda en WebP de 600 px como máximo).

Técnicamente: `apps/carta-lab/theme.mjs` (sin dependencias) lo comparten carta, panel y servidor. El servidor sirve `/theme.css` con el diseño guardado (sin parpadeo al cargar). El `theme.css` estático de GitHub Pages es el estilo Clásico y se regenera con `cd tools && npm run theme`.

## Idiomas y moneda

- **Idiomas:** español, inglés, francés, alemán, italiano y portugués. El restaurante activa los que quiera en *Panel → Ajustes y QR → Idiomas y moneda* (por defecto español e inglés).
- **Qué idioma ve cada cliente:** el elegido en el selector de la carta (se recuerda en su móvil) o, si no, el idioma de su móvil, si está activado. Si no, español. No se usa la IP: el idioma del móvil acierta mejor con turistas y no hace falta enviar datos del cliente a terceros.
- **Textos fijos** (botones, avisos, alérgenos): traducidos a mano en `apps/carta-lab/i18n.json`. Los alérgenos no se traducen nunca con traductor automático.
- **Textos del restaurante** (platos, categorías, subtítulo): se escriben en *Editar → Traducciones* o con *Traducir automáticamente lo que falta* (MyMemory, gratis, con límite diario: unos 5.000 caracteres al día sin registro, o más con la variable `TRANSLATE_EMAIL`). Lo escrito a mano no se sobrescribe; si cambia el texto en español, las traducciones automáticas de ese plato se descartan para regenerarlas.
- **Moneda:** la oficial la elige el restaurante (soles, euros o dólares). El cliente puede ver la carta en soles o euros con un selector; si no elige, y su móvil es de otro país (en-US → USD, es-MX → MXN…), se añade un aproximado. Tipos diarios del Banco Central Europeo y, para el sol, de Frankfurter (`/api/rates`, caché de 12 h). Se puede desactivar en el panel.

## 3D gratis con tu ordenador (IA desde una foto)

El motor principal es **TripoSR** (IA, licencia MIT) en el ordenador del propietario: en el panel, *3D → Hacer foto* o *Fotos o vídeo* (una foto, varias o un vídeo; sin medidas: 26 cm por defecto). Con varias fotos la IA elige la mejor, que pasa a ser la foto del plato. Instalación y uso en `workers/reconstruction/LEEME.md`. La carta indica «3D creado con IA a partir de una foto».

### Opcional: grabar una vuelta (Meshroom)

El motor 3D principal es **gratuito**: el propietario graba el plato desde el panel (cámara o vídeo, 20–100 fotos) y elige *Mi ordenador*. Las fotos esperan en la base de datos hasta que el programa de [`workers/reconstruction`](workers/reconstruction/LEEME.md), que corre en un ordenador con GPU NVIDIA, las recoge, las procesa con **Meshroom** (AliceVision, MPL-2.0), convierte el resultado a GLB, lo aligera (≈150.000 triángulos, texturas WebP de 2048 px) y lo devuelve. El servidor lo ajusta al tamaño real, lo pone en el plato y borra las fotos.

- El ordenador se autentica con una **clave propia** generada en *Panel → Ajustes y QR → Mi ordenador* (se guarda solo su hash).
- API del ordenador: `POST /api/worker/heartbeat`, `POST /api/worker/claim`, `GET /api/worker/scans/:id/frames.zip`, `POST /api/worker/scans/:id/result`, `POST /api/worker/scans/:id/fail`.
- Si el ordenador se apaga a mitad, el escaneo vuelve a la cola a las 3 horas. Desde el panel se puede cancelar.
- Si un modelo sale tumbado o boca abajo, se corrige en *Editar → Modelo 3D* sin volver a subirlo.

## Escaneo 3D desde el panel (KIRI Engine, opcional y de pago)

El propietario escanea el plato sin salir de Gastro IQ: en la carta (modo edición) o en el panel pulsa **Escanear 3D**, mide el plato y rodea el plato grabando con la cámara (una foto por segundo, 20–100 fotos) o elige un vídeo. Las fotos se envían a la API de fotogrametría de [KIRI Engine](https://www.kiriengine.app/api); el servidor consulta el estado (cada minuto mientras haya escaneos pendientes, al abrir el panel y cuando KIRI llama a `/api/kiri/webhook`), descarga el GLB, lo ajusta a tamaño real y lo pone en el plato. Las fotos no se guardan.

- **Coste:** 1 crédito por escaneo (1 USD), aunque falle. Al darse de alta KIRI regala créditos de prueba; para comprar más pide un mínimo de 500 créditos. Hay un **límite mensual** configurable en *Panel → Ajustes y QR* (por defecto 10).
- **Clave de API:** se pega en *Panel → Ajustes y QR*; se comprueba con KIRI, se guarda cifrada (AES-256-GCM con `SESSION_SECRET`) y no se vuelve a mostrar. Alternativa: variable `KIRI_API_KEY`.
- **Webhook (opcional):** en el panel de KIRI, *Settings → Webhooks*, URL `https://gastro-iq.onrender.com/api/kiri/webhook`. Despierta el servidor cuando termina un escaneo; el estado siempre se vuelve a consultar a KIRI.

## Modelo 3D desde una foto (TripoSR)

[Abrir el notebook en Google Colab](https://colab.research.google.com/github/sebastianbouronclem-design/gastro-iq/blob/main/notebooks/triposr_colab.ipynb): subes una foto, genera un `.glb` y lo descargas para subirlo al panel. La IA inventa las partes que no se ven: márcalo como «Generado con IA».

## Publicar gratis en GitHub Pages (HTTPS)

GitHub Pages publica la carta **estática** de demostración (los 5 platos de `menu.json`), sin panel. La carta con los platos subidos es la del servidor.


1. El repositorio es público: con el plan gratuito de GitHub, Pages solo publica repositorios públicos.
2. En el repositorio: **Settings → Pages → Source: GitHub Actions**.
3. Cada `push` a `main` publica `apps/carta-lab` en `https://<usuario>.github.io/<repositorio>/`.
4. Genera el QR:

```bash
cd tools && npm install
node qr.mjs https://<usuario>.github.io/<repositorio>/ qr-carta.png
node qr.mjs "https://<usuario>.github.io/<repositorio>/?mesa=4" qr-mesa-4.png
```

## Añadir un plato escaneado

Lo normal es subirlo desde el **panel** (se prepara solo). Para la carta estática de GitHub Pages, a mano (guía completa en [`docs/3D_ENGINE.md`](docs/3D_ENGINE.md)):

1. Escanea el plato con una app gratuita (Scaniverse, KIRI Engine…) y exporta **GLB**.
2. Mide el plato real (diámetro, o largo si es rectangular) en cm.
3. Prepáralo:

```bash
cd tools && npm install
node prepare-model.mjs --in ~/Descargas/pizza-scan.glb --out ../apps/carta-lab/models/pizza.glb --diameter-cm 32
```

4. En `menu.json`, cambia `"modelStatus": "provisional"` por `"escaneado"` en ese plato.
5. Regenera su imagen (`node make-posters.mjs`) o pon una foto real en `posters/`.
6. Publica y prueba en un iPhone y un Android.

## Reglas del proyecto

- Presupuesto de servicios: 0 €. Nada de pago sin autorización expresa.
- Al cambiar de herramienta, revisar su licencia y la de sus dependencias (ver plan, sección 2).
- Los alérgenos los aporta y aprueba el restaurante. La carta nunca garantiza que un plato sea seguro para una persona alérgica.
- Los datos de `menu.json` son de ejemplo.
