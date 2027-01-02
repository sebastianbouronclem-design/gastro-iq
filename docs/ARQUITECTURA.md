# Arquitectura del servidor

Versión 0.20 · 28 de diciembre de 2026. Un solo proceso de Node 22 en Render (512 MB) con la base de datos en Neon. Sin compilación.

## Dónde está cada cosa

```
apps/server/
  server.mjs      Arranque y apagado
  app.mjs         Monta la aplicación: cabeceras de seguridad, locales, rutas y errores
  rutas/          Qué se puede pedir y con qué permiso
    publico.mjs     carta, archivos, visitas (sin sesión)
    acceso.mjs      Google, contraseña, invitaciones
    panel.mjs       /api/admin, todo con sesión · consumo.mjs · plataforma.mjs (solo administración)
    motor.mjs       /api/worker, con la clave del motor
  lib/            Las reglas. No conocen las direcciones web
    base/           base de datos y esquema, memoria, cifrado, errores, límites y subidas
    acceso/         cuentas y sesiones, identidades, Google, dos pasos, actividad
    carta/          platos, carta pública, archivos, ajustes, idiomas, diseño, medición
    modelos3d/      captura → fotogramas → cola → trabajos → modelos; motor, taller, vajilla, consumo, KIRI
    servicio/       locales, avisos, copia, limpieza
```

`rutas` usa `lib`, nunca al revés, y no hay dependencias circulares.

El panel (`public/panel/`) no se compila. `panel.js` decide las pantallas; `inicio.mjs` (primeros pasos, barra y «Más»), `platos.mjs` (lista) y `nuevo.mjs` (alta en tres pasos) no llaman al servidor: reciben las acciones de `panel.js`. Al cambiar un módulo hay que subir su `?v=` donde se importa.

## Cuatro ideas que conviene conocer

1. **Cada restaurante, su esquema.** `/r/<slug>/` ejecuta las mismas rutas dentro del esquema `giq_site_<id>`. `q()` y `tx()` lo aplican solos; el esquema del local no ve el de los demás ni `public`. La cookie de sesión lleva el local y su `epoch` en la firma.
2. **Memoria** (`base/cambios.mjs`). La carta, los archivos visibles, los colores, los locales y la cola se leen una vez y se olvidan todos con cualquier cambio del panel o del motor. Si se escribe en la base de datos por otro camino hay que llamar a `changed()`; si no, tarda hasta 10 minutos en verse. Si la base de datos no responde, la carta sigue saliendo con lo último leído.
3. **Taller** (`modelos3d/taller.mjs`). Preparar un modelo 3D va en un hilo aparte que muere al terminar. Nada pesado con modelos se ejecuta en el hilo que atiende a los clientes.
4. **Esquema con huella.** `schema.sql` se aplica solo cuando cambia. Solo admite cambios que se puedan repetir (`IF NOT EXISTS`).

## Quién puede qué

| Quién | Cómo se identifica | Qué puede |
| --- | --- | --- |
| Comensal | No se identifica | Carta publicada y sus archivos |
| Equipo de un local | Sesión de ese local | Platos, fotos, escaneos, aprobar modelos, visitas |
| Comercial | Sesión de la raíz, sin permiso de propietario | Añadir platos; ver, cambiar y escanear solo los suyos; no elimina |
| Propietario de un local | Igual, con permiso de propietario | Además: ajustes, diseño, idiomas, equipo, actividad, clave del motor |
| Administración | La cuenta `SUPERADMIN_USER_ID` de la raíz | Alta y suspensión de locales, consumo de todos, datos legales |
| Motor central | Clave propia, solo `/api/worker` | Cola, fotos de los trabajos y copia de seguridad |

`test/seguridad.test.mjs` recorre todas las rutas del panel que hay en el código y comprueba esta tabla. Una ruta nueva sin permiso rompe la prueba.

## Qué datos se guardan y cuánto duran

| Dato | Dónde | Cuánto |
| --- | --- | --- |
| Correo, nombre y fechas de acceso del equipo | `users` | Hasta quitar el acceso |
| Contraseña | scrypt (N=2^14, r=8, p=5), nunca en claro | Igual |
| Verificación en dos pasos, claves de avisos y de KIRI | Cifradas con `SESSION_SECRET` | Igual |
| Fotos de un escaneo | `scan_frames` | Hasta tener el modelo; 12 horas si el envío quedó a medias |
| Actividad del panel | `audit` | 180 días |
| Visitas a la carta (sin IP ni identificador) | `events` | 800 días |
| Dirección de internet de quien llama | Solo en memoria | Una hora como mucho |
| Copia de seguridad | Laptop del propietario | 14 días y la primera de cada mes durante un año |

La limpieza (`servicio/limpieza.mjs`) se hace al arrancar, una vez al día. Los errores se registran sin los valores que cita PostgreSQL.

## Límites del plan gratuito

- **Memoria, 512 MB.** Dos subidas a la vez y un modelo cada vez.
- **Base de datos, 1 GB** (lo publica Neon en `neon.max_cluster_size`). Un escaneo de 72 fotos ocupa unos 150 MB hasta que se procesa. Cuando no cabe otro entero, el servidor contesta 507, el móvil conserva las fotos y lo repite cada 5 minutos, y la administración recibe un aviso. Con otro PostgreSQL, el máximo se fija con `DB_MAX_MB`.
- **Horas de cálculo.** Neon se duerme a los 5 minutos sin consultas. Por eso las visitas se apuntan juntas cada 10 minutos y `/healthz` no toca la base de datos.

## Volver a una versión anterior

La base de datos sigue siendo compatible con la 0.19. La única diferencia: quien haya entrado con contraseña en la 0.20 la tiene guardada con el coste nuevo, que la 0.19 no entiende. Su sesión abierta sigue valiendo y puede entrar con Google o con un enlace nuevo.
