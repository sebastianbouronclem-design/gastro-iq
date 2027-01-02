# Estado del proyecto

**Versión:** v0.03 (en curso, 24-12-2026) · **Fase actual:** 0 — Laboratorio 3D y AR · **Coste acumulado:** 0 €

## Panel más sencillo para los restaurantes · Web 0.25.0 · 2 de enero de 2027

Aprobado por el propietario sobre una imagen del antes y el después. Publicación autorizada por el propietario el 2-1-2027 (petición nº 34). Solo cambia la web; sin cambios en la base de datos ni en el motor.

- **Navegación:** Inicio, Platos, QR y Más, abajo en el móvil y arriba en pantallas anchas. En «Más» está todo lo que antes ocupaba «Diseño», «Visitas» y «Ajustes y QR», en pantallas separadas. La administración conserva sus nueve pestañas; los comerciales ven Platos, QR y Más.
- **Inicio:** tres pasos con lo que ya está hecho (plato, escaneo y QR). Al terminarlos enseña lo que espera una decisión y las visitas de la semana. El paso del QR se da por hecho al descargarlo o cuando alguien abre la carta con él.
- **Añadir plato:** tres pantallas. Se guarda en la segunda y en la tercera se ofrece escanear. Si no se saben los alérgenos, se guarda oculto. Descripción, medidas, modelo propio y traducciones siguen en «Editar».
- **Lista:** una sola acción por plato, interruptor de visible y menú «⋯». Los 3D por revisar van primero.
- **Código:** `public/panel/inicio.mjs`, `platos.mjs` y `nuevo.mjs`; «Ajustes» se divide en tarjetas que usan las dos navegaciones.

**Probado:** 177 pruebas automáticas del servidor y el panel, unidas con la 0.24 (7 nuevas) y 48 del motor y el visor. Recorrido en Chromium a 390 px con cámara simulada (alta, alérgenos, interruptor, menú, revisión del 3D, QR, todas las pantallas de «Más», administración y comercial) y sin desbordes a 320, 390 y 1280 px. **Sin probar en un iPhone o Android físicos ni con un restaurante de verdad.**
## Escaneo más fiable y completar un 3D · Motor 0.21.0 y Web 0.24.0 · 29 de diciembre de 2026

**Publicado** el 2-1-2027 con autorización del propietario (petición nº 33): web 0.24.0 en producción y motor 0.21.0 en `motor-estable`. Pedido por el propietario tras revisar los fideos en un tupper (restaurante «Prueba», escaneo del 23-12, 108 fotos, sin tapete).

**Qué pasó con los fideos.** El 3D no aparecía porque estaba como borrador: el botón del motor decía «Publicar en la carta», pero en un local solo lo envía para que lo acepten. Las manchas claras del plato eran la carcasa lisa de porcelana, que asomaba hasta 0,3 mm por encima de la superficie fotografiada.

**Tiempos medidos** (registros guardados en la laptop):

| Escaneo | Fotos | Bajar fotos | Situar y superficie | Textura | Total |
|---|---|---|---|---|---|
| Omelette | 59 a 1920 px | 12 s | 142 s | 125 s | 5,5 min |
| Amareto, resolución completa | 60 en 4K | 114 s | 840 s | 67 s | 18 min |
| Cerdo, resolución completa | 60 en 4K | 68 s | 838 s | 162 s | 19 min |
| Fideos, mitad de resolución | 108 en 4K | 159 s | sin registro | sin registro | 25 min |

**Cambios**

- **La carcasa queda siempre por debajo de lo fotografiado.** En el modelo real de los fideos, entre el 54 % y el 88 % del radio, la parte que asoma pasa del 3,8 % al 0,0 %.
- **Aviso temprano.** RealityScan trabaja en dos pasos: sitúa las fotos y el motor comprueba cuántas encajan y si falta un lado. Si no sirven, avisa sin calcular la superficie, aunque la entrega sea manual. Si el segundo paso falla, se repite todo seguido como antes.
- **Descarga adelantada.** La laptop baja las fotos mientras el móvil las envía.
- **Completar con más fotos.** Al revisar un 3D hecho con tapete se tocan hasta tres zonas y el móvil pide solo esas vistas. Se unen a las que guarda la laptop. Sin tapete solo se puede «Volver a calcular». El resultado llega como borrador y, si el parecido baja más de dos puntos, se queda el anterior.
- **COLMAP** (respaldo) calcula la profundidad a 2000 px en lugar de 4096.
- **Fotos de los escaneos** en `Gastro IQ escaneos`, en la carpeta del usuario. Antes estaban en la carpeta temporal de Windows; se mueven solas. El registro ya no se pierde al cerrar la app.
- **Solo la hoja del tapete** (`RS_ZONA=1`): preparado y **apagado** hasta medirlo con un escaneo real.

**Probado:** pruebas automáticas y `workers/reconstruction/test/simulacion/recorrido.mjs`, que recorre servidor, motor y Python con un RealityScan simulado (completo, completar, vuelta incompleta, zona y fallo del segundo paso). Pantalla en Chromium a 390 px con cámara simulada: 11 vistas pedidas, 11 recibidas. **Sin probar:** RealityScan de verdad con los dos pasos, un móvil real y completar un plato real.

## Platos que no son redondos · Motor 0.20.0 y Web 0.23.1 · 28 de diciembre de 2026

Pedido por el propietario: los platos no siempre son círculos perfectos y algunos son rectangulares. Se midió el motor con platos calculados por ordenador (redondo, hecho a mano, óvalo, cuadrado, rectangular, bandeja y triangular).

Mismos platos con las dos versiones (error en el percentil 95):

| Plato | Contorno, con tapete | Altura, con tapete | Superficie conservada, sin tapete |
|---|---|---|---|
| Redondo | 0,9 → 0,9 mm | 1,1 → 1,1 mm | 98 → 98 % |
| Hecho a mano | no lo medía → 1,2 mm | → 1,2 mm | 100 → 100 % |
| Óvalo 32 × 22 | 2,2 → 1,0 mm | 1,4 → 1,0 mm | 88 → 100 % |
| Cuadrado 24 | 2,6 → 0,9 mm | 1,7 → 1,2 mm | 93 → 100 % |
| Rectangular 32 × 18 | 3,1 → 1,0 mm | 6,9 → 1,0 mm | 78 → 100 % |
| Bandeja 36 × 13 | 3,7 → 1,1 mm | 13,3 → 1,1 mm | 50 → 100 % |
| Triangular | no lo medía → 1,3 mm | → 1,3 mm | 95 → 100 % |

- **Con tapete:** el borde se mide siguiendo la forma encontrada; si no es un círculo, un óvalo ni un rectángulo, se sigue su contorno real. El ala mantiene su ancho por los cuatro lados. Se aprovecha toda la hoja, y si el plato se sale del papel se dice y se pide repetir.
- **Sin tapete:** se recorta por su silueta. Si hay un vaso o un cubierto pegado, se vuelve al círculo de siempre.
- La vajilla guardada ya no confunde un plato cuadrado con uno redondo del mismo tamaño.

Probado: `ia/test_formas.py` y el resto de pruebas del motor. **Sin probar con un plato real no redondo ni con un escaneo de verdad sobre el tapete.**

## Comerciales con sus platos, venta para Perú y datos del responsable · Web 0.23.0 · 28 de diciembre de 2026

Pedido por el propietario.

- **Comerciales:** en la carta principal, quien no es propietario solo ve y cambia los platos que añadió, y no elimina ninguno. Lo aplica el servidor en todas las rutas de platos, escaneos, visitas y vajilla (`test/comerciales.test.mjs`). Autor en `dishes.created_by`; los platos anteriores se asignan con el registro de actividad. La administración ve de quién es cada uno. Al enseñar la carta con su sesión, un comercial ve la demostración y sus platos, no los de otros. **La carta pública sigue enseñando los platos publicados de todos.**
- **Página de venta** (`restaurantes.html`): para Perú, en soles, con el escaneo hecho por el restaurante y un plato en 3D (el real que se marque como «Plato destacado»). No promete precio ni plazos.
- **Tu empresa:** responsable, domicilio, correo, RUC/NIF y WhatsApp de ventas. Privacidad ampliada con lo que pide el reglamento peruano (DS 016-2024-JUS). Falta que el propietario publique sus datos y que lo revise un abogado.
- **Dominio propio:** servidor preparado; pasos en [`DOMINIO.md`](DOMINIO.md).

## Moneda sin conversión y pestaña «Comerciales» · Web 0.22.0 · 28 de diciembre de 2026

Decisión del propietario: la moneda se cambia, **no se convierte**. Se retiran los tipos de cambio (BCE y Frankfurter), los precios aproximados y la conversión de precios de la 0.21, que queda abajo como historial.

- El propietario elige soles o euros en la carta o en Ajustes, y vale para todos. En la demostración, además, cada persona puede cambiarla en su móvil. En una carta real el cliente no puede: vería un precio falso.
- Pestaña **Comerciales** para la administración: invitar a la demo, reenviar enlaces y quitar accesos.

## Soles o euros en la carta, y ocultos en la propia carta · Web 0.21.0 · 28 de diciembre de 2026

Pedido por el propietario.

- **Selector de moneda** en la carta y en la ficha: soles, euros y, si es otra, la del país del móvil. La elegida se ve primero, como aproximada; la oficial del restaurante sigue siendo la que vale y se dice. Se recuerda en el móvil. `?moneda=PEN` o `?moneda=EUR` abre la carta en esa moneda.
- **Tipo de cambio del sol:** Frankfurter (gratis, sin clave, uso comercial permitido). El resto sigue viniendo del BCE. Las consulta el servidor: no salen datos de los clientes. Si una fuente falla, la otra sigue.
- **Moneda oficial** (Ajustes y QR): al cambiarla se pueden convertir todos los precios al cambio del día, redondeados a 10 céntimos.
- **Ocultos:** con la sesión abierta, la carta enseña al final los platos ocultos con «Mostrar». Los clientes no los reciben.

Probado: 160 pruebas automáticas y recorrido en Chromium a 390 px con móviles de Perú, España, EE. UU. y Alemania. Sin probar en un móvil físico.

## La entrada recuerda la sesión · Web 0.20.1 · 28 de diciembre de 2026

Pedido por el propietario. `/entrar` enseñaba siempre el formulario, aunque la sesión de 90 días siguiera abierta. Ahora lleva directo al último panel usado en ese dispositivo (cookie `giq_ultimo`, que no da acceso a nada). Para cambiar de cuenta o de restaurante: «Salir». Prueba nueva en `test/google.test.mjs`.

## Inspección y reorganización del servidor · Web 0.20.0 · 28 de diciembre de 2026

Pedido por el propietario el 28-12-2026: revisar todo el código, ordenarlo, optimizarlo y comprobar que no se filtran datos. El motor sigue en la 0.19.0. Mapa, permisos y datos guardados en [`ARQUITECTURA.md`](ARQUITECTURA.md).

**Seguridad y datos.** No se encontraron secretos ni datos de clientes en el código ni en los 164 commits del historial, que es público. No se encontró forma de pasar de un local a otro. Se corrigió:

- Las fotos y modelos de platos ocultos de la carta principal se podían abrir sin sesión si se conocía su dirección. En los locales ya estaba bien.
- El límite de intentos se fiaba del último valor de `X-Forwarded-For`. Ahora usa la dirección que pone Cloudflare y, además, cuenta los fallos por correo.
- Las respuestas al cuestionario, que pueden llevar un contacto, y los ajustes de la carta principal estaban abiertos a todo su equipo. Ahora, solo a propietarios.
- La actividad de más de 180 días y las fotos de envíos a medias solo se borraban si alguien entraba al panel. Ahora hay limpieza diaria.
- Contraseñas: coste mínimo de OWASP (las antiguas se refuerzan al entrar) y se rechazan las más comunes.
- «Cerrar en los demás dispositivos», para un móvil perdido. Quien entraba con Google no tenía forma de hacerlo.
- El código de invitación ya no viaja en la dirección, y el registro de errores no guarda los valores que cita PostgreSQL.

**Funcionamiento.**

- Preparar un modelo 3D va en un hilo aparte: antes paraba todas las cartas mientras duraba.
- Un escaneo de 108 fotos ocupa 221 MB de los 1.024 de la base de datos. Unos pocos en espera la llenaban y no se habría podido ni entrar. Ahora se frena antes, el móvil conserva las fotos y avisa a la administración.
- Si la base de datos no responde, la carta sigue saliendo. Al publicar o dormirse, el servidor termina lo que está en marcha.
- Si la carta principal se quedaba sin platos, el siguiente arranque volvía a poner los de demostración y cambiaba el nombre.

| Medida (mismo ordenador) | 0.19 | 0.20 |
| --- | --- | --- |
| Cartas paradas al guardar un modelo de 11 MB | 1,6 s en total, 0,6 s seguidos | Menos de 0,02 s |
| Memoria máxima al guardar un modelo de 11 MB / 21 MB (hay 512) | 425 / 555 MB | 300 / 400 MB |
| Consultas por visita a la carta de un local | 34 | 12 la primera, 0 las siguientes |
| Consultas al arrancar con 20 locales | 86 | 4 |
| Archivo más largo del servidor | 527 líneas | 345 líneas |

| Prueba | Tipo | Resultado |
| --- | --- | --- |
| Servidor y panel | Automática (PGlite y PostgreSQL 16) | 158 de 158; 20 nuevas |
| Todas las rutas del panel: sin sesión, con la de otro local, desde otra web y sin permiso | Automática, leídas del código | Correcto |
| Motor y visor | Automática | 48 de 48 |
| 88 respuestas de la 0.19 y la 0.20 sobre la misma base de datos | Comparación | Iguales, salvo horas, número de versión y orden de campos |
| Modelos preparados con las dos versiones | Comparación | Idénticos byte a byte |
| Recorrido con cámara, cortes, Google simulado, avisos, motor 0.19 y copia | Banco en Chromium | Correcto |
| Volver a la 0.19 con la base de datos de la 0.20 | Ensayo | Carta y sesiones bien; quien entró con contraseña en la 0.20 necesita Google o un enlace nuevo |

**Publicado** el 28-12-2026 a las 16:42 UTC, con autorización del propietario (petición nº 25). Comprobado en producción: versión, carta principal, local `prueba`, entrada y privacidad; la foto de un plato oculto da 404; esquema al día en la raíz y en el local; mismos platos, cuentas y fotos en espera; limpieza hecha sin borrar nada. Render entrega la dirección de Cloudflare y es distinta del último intermediario: el límite anterior contaba juntos a visitantes distintos. El 3D se comprobó con el mismo código en Chromium con WebGL, no en la web publicada: el navegador de comprobación no tiene WebGL.

**Pendiente de comprobar:** 3D y realidad aumentada en un móvil real con la 0.20, y un modelo de verdad enviado por el motor.

## Acceso con Google, envío que no se pierde, avisos y copias · Web 0.19.0 y Motor 0.19.0 · 28 de diciembre de 2026

Pedido y autorizado por el propietario el 28-12-2026. Detalle y pasos en [`ACCESO.md`](ACCESO.md).

- **Acceso con Google**, solo por invitación, con contraseña de reserva y una entrada común para todos los locales. Activado en producción el 28-12-2026: aplicación publicada en Google, `GOOGLE_CLIENT_ID` en Render y botón visible en `/entrar`. Primera entrada real correcta ese mismo día, con la cuenta del propietario.
- **Envío de los escaneos**: continúa tras cerrar el panel, perder la red o reiniciarse el servidor. Mientras tanto se puede usar el resto del panel. Una llamada durante el escaneo ya no lo tira si hay vistas suficientes.
- **Avisos en el móvil** para el restaurante (3D listo, repetir, fotos sin enviar) y para la administración (escaneo esperando con la laptop apagada).
- **Copia de seguridad diaria** en la laptop, con programa de restauración.

| Prueba | Tipo | Resultado |
| --- | --- | --- |
| Servidor y panel | Automática (PGlite y PostgreSQL 16) | 138 de 138; accesos 10, avisos 8, copias 5 y envíos 12 son nuevas |
| Copia y restauración, archivos byte a byte | Automática (PostgreSQL 16) | Correcto: misma carta, cuentas, contraseñas y estadísticas |
| Motor y visor | Automática | 48 de 48 |
| Cifrado de avisos | Ejemplo oficial del RFC 8291 | Idéntico |
| Entrada con Google por HTTPS desde otro dominio | Banco, con un Google simulado | Correcto en Chromium |
| Escaneo de 64 fotos con corte de red y pestaña cerrada en la 24 | Banco, cámara simulada | Sigue en la 24, llegan 64, ninguna repetida |
| Motor real: copia, segunda copia y restauración | Banco | Correcto |
| Base creada con la 0.18.2 y abierta con la 0.19.0 | PostgreSQL 16 | Correcto, sin cerrar sesiones |

**Sin probar en real:** los avisos en un iPhone y un Android, y la copia en Windows.

Estudiado y aplazado: sacar los archivos de PostgreSQL. Cloudflare R2 es gratis hasta 10 GB, pero pide tarjeta y no admite tope de gasto; Backblaze B2 parece encajar mejor con la regla de 0 €. Se decide antes del primer restaurante real.

## Tapete, vajilla medida y aprobación por el restaurante · Web 0.18.0 y Motor 0.18.0 · 24 de diciembre de 2026

**Publicado** el 24-12-2026 en producción (web 0.18.2) y en `motor-estable` (motor 0.18.0), con autorización del propietario.

Decisiones del propietario: el negocio será en Perú, el restaurante escanea sus platos y se acepta el tapete impreso. No se incluye a Claude ni otra IA de pago en la creación o revisión del 3D; primero se prueba este trabajo con platos reales.

### Qué cambia

- **Tapete** (`apps/carta-lab/tapete/*.pdf`: A2, A2 en dos hojas A3 y A3). Marcadores AprilTag 36h11 con posiciones conocidas. Se descarga desde la pantalla de escaneo. Si la línea de 10 cm no mide 10 cm, se corrige la escala.
- **Captura en el móvil**: la cámara se sitúa leyendo los marcadores (js-aruco2, MIT, en un Worker) y fotografía sola lo que falta: 64 vistas en tres alturas. Sin brújula ni orden obligatorio. La ruta sin tapete sigue disponible con 72 vistas (antes 108).
- **Motor**: el tapete da mesa, centro y tamaño reales. Se mide el contorno (círculo, óvalo o rectángulo) y el perfil del plato, y el borde y el lateral se rehacen limpios **antes** de texturizar, de modo que el filo y los dibujos siguen saliendo de las fotos. Corrección suave de color con el papel. Sin tapete, el proceso anterior no cambia.
- **Parecido con las fotos (0–100)**: se dibuja el modelo desde las cámaras reales y se compara detalle, color y contorno. Sustituye a la nota técnica al decidir. Por debajo de 60 se prueba con el otro motor y, si no mejora, se devuelve el motivo al restaurante.
- **Aprobación**: en los locales el modelo llega como borrador; la carta no cambia hasta que alguien lo acepta. Se puede volver al modelo anterior y usar la vista 3D como foto.
- **Vajilla**: cada escaneo con tapete aprende el plato vacío y lo reutiliza.
- **Panel**: pestañas Platos, Diseño, Visitas y Ajustes. Alérgenos obligatorios para mostrar un plato (o «no contiene ninguno»). Soles por defecto en locales nuevos y nota de precios (IGV, recargo). Verificación en dos pasos, actividad de 180 días, restablecer el acceso de un propietario y datos legales.
- **Carta**: «Ver en mi mesa» es la acción principal; el selector de calidad y el botón Objeto quedan para pruebas (`?calidad=1`, `?objeto=1`). Avisa cuando los alérgenos no están confirmados. La conversión de moneda funciona con base distinta del euro; el BCE no publica el sol, así que no hay conversión en cartas en soles. Página `/privacidad.html`, enlazada solo con responsable y correo rellenos.
- **Servidor**: la caída por memoria del 23 y 24-12 se reprodujo (hasta 673 MB al preparar el ZIP de 108 fotos) y se corrigió: el motor descarga las fotos de una en una, máximo dos subidas a la vez. La cola se consulta en memoria para que Neon pueda dormir. Altas cerradas salvo `REGISTRO_ABIERTO=1`. CSP y HSTS. Render ejecuta `scripts/comprobar.mjs` al instalar: una versión que no arranca no se publica.
- **Motor sin nadie delante**: atiende de 7 a 24 h de Lima (`HORARIO`, `ZONA_HORARIA`), fuera consulta cada 30 min. Guarda las fotos de los últimos 60 trabajos (`HISTORIAL`) para rehacerlos cuando el motor mejore.

### Evidencia

| Prueba | Tipo | Resultado |
| --- | --- | --- |
| Servidor, panel y carta | Automática (PGlite) | 104 de 104 |
| Motor y visor (Node) | Automática | 45 de 45 |
| Limpieza 3D (Python) | Automática | 42 de 42 |
| Escena sintética: plato de 27,0 cm con filo y dibujos, superficie con ruido y agujeros | Banco | 27,0 cm medidos, perfil con 0,3 mm de error mediano |
| Cámaras calculadas con COLMAP (CPU) sobre esas fotos | Banco | Error de posición 0,1 mm; tapete 0,26 mm |
| Ocho formas (óvalo, cuadrado, rectángulo, bol, llano, pizarra, comida que desborda, hoja) | Banco | Medidas a ±2 mm; el bol de 7 cm sale 6 mm más bajo |
| Nota de parecido | Banco | Bueno 97 · fotos desajustadas 4 mm 57 · mesa pegada 29 · borde comido 29 · esfera de ruido 2 (la nota técnica le daba 100) |
| Cámara en Chromium con vídeo falso | Banco | 64 de 64 vistas en 65 s |
| Recorrido completo: fotos → cola → motor → borrador → aprobación → carta | Banco, con RealityScan simulado | Correcto |

### Incidencia del 24 de diciembre

Al publicar la 0.18.0, las fotos y los modelos 3D dejaron de verse en la web. El controlador de PostgreSQL no admite lecturas binarias y corrompía los archivos al pasarlos por texto; los datos guardados no se tocaron. Las pruebas usaban solo PGlite, que no lo reproduce. Corregido en la 0.18.1: los archivos viajan en base64, se comprueba su huella antes de guardarlos en caché y las pruebas de cada cambio se ejecutan también contra PostgreSQL 16. Duró nueve minutos (19:44 a 19:53 UTC). Los navegadores que abrieron la carta en ese rato guardaron las copias malas, así que en la 0.18.2 las direcciones llevan una versión (`MEDIA_VERSION` en `lib/dishes.mjs`) y se piden de nuevo.

### Pendiente

- **Física**: RealityScan real con fotos del tapete, móviles iPhone y Android, tapete impreso, AR en mesa. Nada de esto se ha probado todavía. El umbral de 60 en el parecido está calibrado con escenas sintéticas; hay que revisarlo con 10 platos reales.
- Mover fotos y modelos fuera de PostgreSQL (Cloudflare R2: cuenta y claves del propietario). Mientras tanto hay caché en disco en el servidor.
- Texto de privacidad: rellenar responsable en Restaurantes y revisión por un abogado (Ley 29733 de Perú y RGPD).
- Dominio propio antes de imprimir QR.

## Registro público de restaurantes · Web 0.17.0 · 23 de diciembre de 2026

- Compartir /registro para crear un restaurante. Correo normalizado y contraseña de al menos ocho caracteres. Nombre comercial opcional. El correo es un identificador sin verificación por correo en esta versión. Se permite un alta de autoservicio por correo, con un límite de ocho intentos por IP en quince minutos.
- La creación del esquema, del propietario y de la vinculación con el motor central es transaccional. Se emite una sesión solo para el nuevo local. El nombre y el correo nunca conceden acceso a otro establecimiento. El operador puede suspenderlo desde Restaurantes.
- /entrar permite volver a un local creado por registro público. Los equipos invitados y los locales privados conservan su panel propio. La carta pública y sus QR siguen abiertos a los comensales. Se mantiene la gestión de claves del motor en la plataforma. Si cambia su clave hay que volver a vincular los locales en Restaurantes.
- Pruebas con dos altas independientes, colisión de correo, sesión, permisos, suspensión, cola central y Chromium con pantalla de móvil. No se crean cuentas de prueba en producción.

## Captura guiada y envío independiente · Web 0.16.0 · 23 de diciembre de 2026

- Tres fases de 36 vistas para platos y botellas. La elevación se expresa sobre la mesa. El anillo mide sectores de orientación únicos. Para cerrar una fase automática se exige volver al rumbo de la primera vista y recuperar un encuadre visual parecido. Es una estimación, el teléfono debe desplazarse alrededor del producto. Si falla la orientación, el modo manual requiere confirmaciones cada nueve vistas y al regresar al inicio. No certifica cobertura.
- Se conserva el protocolo de fotogramas JPEG del motor 0.15.0. La importación desde galería no usa la guía por fases.
- Tras abrir la captura en el servidor, el panel guarda las imágenes en IndexedDB y envía tandas en orden, con reintentos de red, 408, 429 y 5xx. Si falla el almacenamiento se permiten hasta 64 MiB en memoria. La pestaña debe permanecer abierta. No se recupera una captura tras cerrar la pestaña. Los archivos confirmados se eliminan, el cierre limpia la sesión y al iniciar se purgan restos de más de dos horas.
- El servidor valida la posición de cada tanda en una transacción y compara los bytes al repetirla. El cierre valida el total y admite confirmaciones duplicadas. Se mantienen las llamadas antiguas sin posición.
- Validación con Node, PGlite y Chromium con vídeo y orientación sintéticos. Queda por comprobar en móviles físicos la precisión del rumbo, los reflejos y la capacidad disponible con capturas de alta resolución.

## Calidad de vista y captura por alturas · Motor 0.15.0 · 23 de diciembre de 2026

- La carta con dos GLB ofrece Automática, Estándar y HD. En táctil empieza con la copia ligera y al ampliar pide el original salvo ahorro de datos o conexión 2G. El parámetro detalle=1 abre el original. Se conservan la órbita, la rotación, el centro y el campo visual durante el cambio. No se guarda la selección.
- La cámara guiada para platos pide 36 vistas por vuelta, con elevaciones de 65–80°, 35–50° y 10–20° sobre la mesa. Los avisos de encuadre se basan en el contraste de bordes y son orientativos. Sin sensores se puede continuar manualmente. Las botellas conservan dos vueltas y 60 vistas. La importación desde vídeo sigue con 48. El máximo por captura sube a 108, en varios envíos de hasta 60. Revisar espacio y tiempo de cola en los pilotos.
- En la fase final se admite vajilla sin mesa si el labio y el apoyo son coherentes. La base es una aproximación geométrica. El suavizado vertical solo actúa en la banda exterior próxima al tono de la cerámica. Los GLB publicados no se reemplazan.
- La órbita polar del visor web y Objeto se limita a 55°, 65°, 70° o 75° según discontinuidades del borde. El control WebXR usa ese umbral. Se mantienen 89° en botellas. Quick Look y Scene Viewer externos controlan su propia cámara.
- Pruebas locales con PGlite, Node y Python, cámara y sensores simulados en Chromium y comparación de ambos GLB de Cerdo. Pendiente validar con cámara física, nueva reconstrucción completa en el portátil y AR en dispositivos.

## Inventario y medición de producción · Motor 0.14.0 · 23 de diciembre de 2026

- Consumo 3D en el panel web muestra los productos, fechas, medidas, versiones, archivos y escaneos. La vista global y los costes requieren SUPERADMIN_USER_ID en la raíz. Cada local ve solo su actividad. El motor muestra la raíz y los locales vinculados a su clave, y permite actualizar la consulta desde Consumo.
- Mes calendario UTC. Los modelos se cuentan por versión creada. Las regeneraciones cuentan nuevas versiones de un producto con versión previa. Los archivos se miden por bytes de medios, derivados móviles y capturas temporales actuales, sin incluir la sobrecarga de PostgreSQL. Se conservan metadatos de versiones, no copias de modelos sustituidos. La regeneración desde la foto disponible es aproximada y no reconstruye los fotogramas eliminados.
- Los intentos se identifican por UUID para no duplicar el envío al publicar. Se mide el tiempo de reconstrucción sin revisión humana. Las muestras de CPU/GPU y el máximo de RAM corresponden al equipo completo durante cada trabajo de la app de escritorio. Los trabajos cortos o anteriores pueden no tener lecturas. Los datos antiguos no se imputan. El coste estimado usa horas medidas × potencia indicada en kW × tarifa actual. Sin potencia o tarifa no se estima.
- Avisos informativos al 80 y 100 por ciento. Publicación automática habilitada por el operador solo con puntuación de 80 o más y sin alertas técnicas. Por debajo de 65 se recomienda otra captura. La revisión y la publicación manual son decisiones separadas.
- Antes de publicar la rama motor-estable comprobar el manifiesto de actualización, las pruebas del servidor y del motor. Prueba integrada en Chromium con PGlite y motor en modo de ejemplo. Quedan pendientes la GPU real y las pruebas físicas en los locales.

## Piloto multirrestaurante · 23 de diciembre de 2026

Se conservan las direcciones originales de carta, panel y Motor 3D. El restaurante anterior permanece en el esquema public. Los pilotos se crean vacíos y sin platos de demostración.

### Puesta en marcha

1. Antes del despliegue, verificar copia de seguridad, permisos de creación de esquemas en PostgreSQL y la identidad del propietario en public.users. Mantener SESSION_SECRET estable y configurar PUBLIC_URL con el origen HTTPS de la plataforma sin ruta.
2. Asignar SUPERADMIN_USER_ID al ID de una cuenta propietaria existente y activada de la raíz. Si se omite, la gestión de restaurantes queda cerrada. No elegir el primer ID por defecto. El acceso se comprueba en el servidor.
3. Entrar en /panel/ → Restaurantes. Indicar nombre, dirección estable y correo del propietario. Entregar en privado el enlace de un uso con validez de siete días. Se puede renovar mientras siga pendiente. No se envían correos automáticamente.
4. El propietario entra por /r/<slug>/panel/, gestiona el equipo y el diseño, y descarga el QR general o por mesa desde Ajustes y QR. La carta pública está en /r/<slug>/. Los miembros del equipo pueden gestionar platos y capturas y consultar estadísticas. Los cambios de identidad, idiomas, accesos y clave del motor requieren al propietario del local.
5. Comprobar en un móvil sin sesión que el QR solo abre la carta publicada correcta. Probar carga, escaneo y AR con el motor vinculado a ese local antes de entregar la prueba. Suspender bloquea las nuevas solicitudes y revoca sesiones web sin borrar datos. Reactivar conserva dirección y QR.

### Aislamiento y límites del piloto

- Registro public.giq_restaurants y un esquema giq_site_<id> por alta. El ID procede del registro y se valida antes de formar el identificador SQL. SET LOCAL limita la ruta de búsqueda a la transacción y evita reutilizar el contexto al devolver conexiones al pool. No hay RLS ni roles PostgreSQL por local. El servidor comparte una credencial, por lo que debe mantenerse el contexto al añadir rutas y trabajos de fondo.
- El alta de esquema, ajustes e invitación se confirma en una sola transacción. Al arrancar se aplica schema.sql a cada local. Incluir todos los esquemas en copias de seguridad y migraciones. Revertir la aplicación deja los esquemas intactos pero sin rutas de acceso.
- El superadministrador gestiona altas, invitaciones pendientes, suspensión y reactivación. Abrir el panel de otro local exige credenciales de ese local. No hay suplantación. Las sesiones usan firma y versión de restaurante. La clave de la raíz y los créditos KIRI no se comparten con los pilotos.
- Las colas y los datos siguen separados. El superadministrador puede asignar el motor central de forma individual.

### QR, motor compartido y actividad comercial · 23 de diciembre de 2026

- En Ajustes y QR se descarga PNG o SVG de la carta general o de una mesa. Los QR nuevos abren /q/<uuid> o /q/carta para la raíz. La redirección temporal sin caché conserva la mesa. Mantener PUBLIC_URL, el dominio y el campo qr_key al restaurar o migrar. Los QR anteriores con ruta directa siguen funcionando, pero no permiten distinguir el origen QR.
- En la raíz, conectar el motor con la clave de Ajustes y QR y activar la cola automática en la laptop. Verificar que esa clave sea exclusiva del equipo de confianza. Desde Restaurantes → Vincular motor 3D, habilitar solo los locales autorizados. Si ya tienen un motor propio, el propietario debe desconectarlo antes. El alcance incluye descargar fotos, revisar y publicar modelos. Al rotar la clave central se requiere vincular de nuevo. Esperar a terminar los trabajos antes de rotarla o suspender un local.
- Los identificadores numéricos del motor reservan bloques de 1.000.000.000 por restaurante, con el bloque cero para la raíz. Se valida el rango entero seguro. La cola combina los pendientes por antigüedad y muestra el identificador del local junto al plato. Las reservas siguen siendo atómicas en el esquema de origen. Los locales suspendidos se excluyen.
- Estadísticas por establecimiento en el panel del local y en Restaurantes → Estadísticas. Ventanas móviles de 7, 30 o 90 días frente al periodo anterior. Incluye aperturas, enlaces QR, vistas, pulsaciones AR, sesiones WebXR, errores y desglose por plato y mesa. Se miden eventos anónimos, sin deduplicar personas. El QR mide aperturas del enlace etiquetado, que también puede compartirse. Sin ventas, ingresos ni integración con TPV.
- Validado con 32 pruebas del servidor, PGlite, Chromium a 390 px y el motor 0.13.1 en modo --modelo-ejemplo --una-vez para dos establecimientos con un plato homónimo. Pendientes de validación física la lectura impresa, la reconstrucción en GPU y AR. Sin despliegue en Neon o Render.

## Motor 0.13.1 y zoom por visita · 22 de diciembre de 2026

- El zoom se conserva durante la visualización. Cerrar Objeto, pulsar Escape o recuperar la página desde la caché de navegación restablece órbita y campo de visión. No se guarda en almacenamiento web ni en la ficha. WebXR inicia en escala 1:1 en la primera colocación de cada sesión. Quick Look y Scene Viewer mantienen el control de sus sesiones nativas.
- Tarjetas de hardware más bajas y menos espacio entre producción, cola y revisión. Con 1468 px de ancho en Chromium la altura de las métricas pasó de 145 a 86 px y la cola en reposo subió 197 px. Se conservan todos los controles y gráficas.
- Verificadas 40 pruebas del visor y motor. Gestos táctiles, restauración de página y cola simulados en Chromium. Pendiente validación física de AR en el teléfono.

## Motor 0.13.0 · 22 de diciembre de 2026

- Centro de producción de escritorio claro, adaptable a la ventana, con animaciones que respetan el movimiento reducido. Ajustes reúne cola automática, publicación, actualización y apagado. Estilos en app/index.html para mantener el paquete de 13 archivos.
- Monitor local del sistema. CPU y RAM cada dos segundos, GPU NVIDIA por nvidia-smi o motor más ocupado de Windows por CIM. Sin contador se muestra un guion y se vuelve a intentar. No se envían métricas de hardware a la carta.
- Cinco etapas con porcentajes estimados por hitos. El tiempo restante combina duración y avance, con referencia inicial de 15 min para fotogrametría, 1 para IA y 30 para Meshroom. Cuando hay historial local publicado del mismo tipo, perfil y cantidad similar de fotos, se usa su mediana. Si se supera el plazo, se recalcula según el último hito.
- Puntuación técnica orientativa de 0 a 100. Geometría 45, textura 35, proporción de botella o método de plato 10 y peso móvil 10. Para bordes no comprobados se asigna crédito parcial. No se altera la política de revisión ni se mide la fidelidad visual al original. Historial con nota si queda registro local.
- 25 pruebas Node y comprobación local del actualizador desde 0.12.0. Interfaz probada con Chromium y cola simulada a 1280, 1024, 768 y 390 px. Falta validar la telemetría Windows, el tiempo de trabajos reales y la actualización en el portátil del propietario.

## Carta y panel · perfiles y escala · 22 de diciembre de 2026

- Antes de grabar o importar se selecciona Plato de comida o Botella. La elección determina las medidas, el recorrido, el análisis del vídeo y la ruta del motor. La opción de botella sigue limitada a envases de sección circular. La versión del motor local continúa en 0.12.0.
- Objeto permite alejar y acercar, conserva los límites de 75° y 89° e incluye un botón inferior derecho para recuperar la vista inicial. La mesa admite escala libre. WebXR táctil usa un adaptador temporal del model-viewer incluido que evita el ajuste automático a 1 y ofrece un botón 1:1. Quick Look y Scene Viewer tienen controles propios.
- Chromium móvil local con dos contactos simulados y el omelette, comprobado acercar, alejar, soltar, volver a abrir Objeto y restablecer. Pruebas unitarias de escala y limpieza WebXR. Pendiente prueba física de los visores AR en iPhone y Android.

## Motor 0.12.0 y captura asistida · 22 de diciembre de 2026

- El GLB publicado del Amareto tiene dos componentes con un intervalo vertical vacío de 19,46 mm a escala de ficha (30 × 86 cm). Sin el vídeo original no se atribuye a una causa concreta. El control de botella detecta el corte antes de exportar, incluso con islas UV. No se ha modificado la carta de datos ni se ha reconstruido la parte ausente.
- Captura con zona óptica ajustada al visor, ángulo, progreso, tramo pendiente y avisos de exposición, reflejos y detalle por franjas. Son indicios visuales, no segmentación semántica. Sin sensores se mantiene la captura temporal. Medidas en mm o cm con vista previa en cm. En vídeos importados se ahorra la tercera búsqueda cuando la segunda candidata es distinta, suficientemente nítida y sin alertas.
- La selección del motor procesa hasta tres archivos en paralelo y conserva orden e índices. Mediana local de tres ejecuciones con 60 JPEG 3840 × 2160 de prueba generados con dos texturas repetidas, 1295 ms antes y 478 ms después, 51 imágenes seleccionadas. No mide la fotogrametría ni el tiempo total en el portátil.
- Carta con imágenes grandes, categorías con conteo, dos columnas en escritorio y transiciones que respetan la reducción de movimiento. Pruebas locales de Chromium en 320, 390 y 1024 px y cámara simulada de 3840 × 2160 para plato y botella. 34 pruebas Python, 32 del motor y visor, 25 de servidor. Pendiente prueba física con brújula, vidrio, iluminación variable y tiempos de RealityScan o COLMAP.

## Motor 0.11.0 · 22 de diciembre de 2026

- Ajuste del borde por sectores y separación de mesa en platos texturizados con suficiente evidencia. Si hay dudas, se mantiene la vía anterior. Las botellas se excluyen del recorte.
- Base cerámica estimada, apoyo plano y color del borde. Se mantienen las fotos sobre la superficie superior. Normales suavizadas, rugosidad local y menor realce del grano neutro.
- WebXR adapta la sombra al colocar la pieza si dispone de luz estimada. La iluminación de Quick Look y Scene Viewer depende del visor nativo.
- Validación local con el GLB publicado del omelette, preparado a los 18 cm de la ficha. Vista móvil de 13 492 triángulos revisada a 45° y 75° en Chromium desde dos orientaciones. USDZ validado con OpenUSD. La cara fotográfica sigue siendo una superficie abierta sobre una base cerrada y puede pedir revisión lateral. Se conserva la alerta.
- No se sustituyen modelos existentes. Comprobar en el portátil la actualización, un escaneo de principio a fin y la escala sobre una mesa real en iOS y Android.

## Enlaces

| Qué | Dónde |
| --- | --- |
| Carta con base de datos (servidor) | https://gastro-iq.onrender.com/ |
| Panel del restaurante | https://gastro-iq.onrender.com/panel/ |
| Página y cuestionario para restaurantes | https://gastro-iq.onrender.com/restaurantes.html |
| Guía de escaneo | https://gastro-iq.onrender.com/guia.html |
| Carta estática de demostración | https://sebastianbouronclem-design.github.io/gastro-iq/ |
| TripoSR en Colab | `notebooks/triposr_colab.ipynb` (enlace en el README) |

## Infraestructura (todo en planes gratuitos)

| Servicio | Uso | Límites a vigilar |
| --- | --- | --- |
| Render · servicio web `gastro-iq` (free, Frankfurt) | Servidor, panel y carta dinámica | Se duerme tras ~15 min sin visitas (primera carga ~1 min). Despliega solo con cada push a `main`. Vigilar los minutos de build incluidos en el workspace |
| Neon · proyecto `gastro-iq` (free, Frankfurt, 0,25 CU) | PostgreSQL: platos, fotos y modelos (bytea), eventos, cuestionarios | 1 GB por rama. A 13-12-2026: 8 MB usados (5 platos demo, 10 archivos, 385 kB) |
| GitHub Pages | Carta estática de demostración | Solo repositorio público |

Variables en Render: `DATABASE_URL`, `SESSION_SECRET`, `PUBLIC_URL`, `NODE_VERSION`. La contraseña del panel **la crea el propietario** con un enlace de activación de un solo uso (`apps/server/scripts/setup-code.mjs`); se guarda cifrada (scrypt) en la base de datos.

## Fase 0 — tareas

| Tarea | Estado | Evidencia / notas |
| --- | --- | --- |
| Estructura del repositorio y documentación base | Implementada | README, CLAUDE.md, docs/ |
| 5 modelos provisionales a tamaño real | Implementada | `tools/make-placeholders.py` |
| Herramienta de preparación de escaneos (CLI) | Implementada | `tools/prepare-model.mjs` |
| Carta web: categorías, ficha, visor 3D, botón AR, degradación a foto | Implementada | Probada en Chrome a 390 px sin errores |
| Publicación en GitHub Pages + QR | Validada | Despliegue con Actions correcto |
| Servidor de laboratorio (Node + Express + PostgreSQL) | Validada | Desplegado en Render; carga los 5 platos demo en Neon; `/api/menu` responde desde la base de datos |
| Panel: alta, edición y borrado de platos con foto y modelo GLB | Implementada | Pruebas de API y prueba en navegador local: subida de foto + GLB, escala a 22 cm, vista previa 3D, aparece en la carta |
| Modo propietario en la carta (Añadir, Editar, Ocultar) y solo lectura para quien escanea el QR | Implementada | 5 pruebas de API (activación, contraseña, ocultar/mostrar, visitante rechazado) y prueba en navegador móvil: el propietario edita el precio con foto de cámara y vuelve a la carta; el visitante no ve botones y su intento de ocultar recibe 401 |
| Contraseña creada por el propietario (enlace de un solo uso, scrypt, sesión de 90 días, cambio desde Ajustes) | Implementada | Pruebas automáticas |
| Foto con la cámara del móvil o de la galería | Implementada | Prueba en navegador (selección de archivo); falta probar la cámara en un móvil real |
| Preparación automática del modelo al subirlo (escala real, orientación, WebP, ≤ 8 MB) | Implementada | Prueba automática: reescalado a 25 cm ± 0,3 |
| Fotos: 1200 px WebP sin metadatos | Implementada | Prueba automática (1600 → 1200 px) |
| Medición anónima (aperturas, vistas, pulsaciones AR, sesiones AR, errores) | Implementada | Prueba automática y en navegador local |
| Página para restaurantes + cuestionario con consentimiento | Implementada | Prueba en navegador local: respuesta guardada y visible en el panel |
| Guía de escaneo en la web | Implementada | `guia.html` |
| QR por mesa desde el panel | Implementada | Prueba automática |
| Escaneo 3D desde el panel con KIRI Engine (cámara o vídeo → fotos → API → GLB a tamaño real en el plato) | Implementada, sin validar con KIRI real | 8 pruebas contra un KIRI simulado (clave cifrada, mínimo 20 fotos, ciclo completo, fallo, límite mensual, sin saldo, webhook) y prueba en navegador con cámara simulada (23 fotos → modelo en el plato). Falta la clave real del propietario y un escaneo de verdad |
| Motor 3D gratis en el ordenador del propietario: cola, clave del ordenador, programa para Windows, cancelar, corregir orientación | Validado en la laptop | Base del motor actual (RealityScan → COLMAP → IA). Meshroom queda solo como opción avanzada |
| Carta multilingüe (es, en, fr, de, it, pt) y precio aproximado en la moneda del visitante | Implementada | 7 pruebas (idiomas activos y respaldo, alérgenos, traducción automática, no pisar lo manual, descartar al cambiar el español, límite diario, categorías, tipos del BCE) y prueba en navegador con móviles en-US y es-ES. Traductor (MyMemory) y BCE reales sin probar desde aquí |
| Diseño de la carta: 6 estilos listos, letra (12 fuentes propias con licencia OFL), colores con control de contraste, esquinas, movimiento al cargar y logo, con vista previa en vivo en el panel | Implementado | 8 pruebas automáticas (contraste de los estilos y de cualquier color de botón, validación, archivos de fuentes, theme.css estático, guardar y servir /theme.css, rechazo de diseños ilegibles y de visitantes, logo con transparencia). Prueba en navegador (escritorio y móvil 390 px): estilos, colores con ajuste automático, letras, logo, vista previa de carta y ficha, carta del visitante, giro del 3D, «reducir movimiento» y esqueleto de carga; sin errores. Falta verlo en un móvil real |
| Acceso con correo y equipo: cuentas por persona, invitaciones por enlace (7 días), propietario/equipo, restablecer y quitar acceso con cierre de sesiones, paso automático desde la contraseña única | Implementado | 10 pruebas automáticas (activación, paso desde la contraseña única, invitación de un solo uso, permisos, cambio de contraseña que cierra otras sesiones, restablecer y quitar acceso, último propietario, cookie manipulada, límite solo de fallos). Prueba en navegador con dos móviles (propietario e invitada): crear cuenta, invitar, aceptar, salir y volver a entrar, quitar acceso con la sesión abierta; sin errores |
| 3D desde la foto con IA (TripoSR, MIT) en el ordenador del propietario: botón «Crear 3D desde la foto» (con foto en el momento), petición automática al subir foto, aviso «3D creado con IA» en la carta (6 idiomas), instalador de Windows (uv + Python 3.11 + PyTorch CUDA 12.4 + modelos) | Validado en la laptop (falta un plato real de punta a punta) | Prueba física en la laptop del propietario (RTX 3070 Laptop, 8 GB): instalación completa con `instalar.bat` y `probar-ia.bat` con una foto de ejemplo → modelo de 99.864 triángulos en 15 s, enderezado 35°, colores correctos. Mejoras tras revisar el resultado: suavizado Taubin, nivelado automático, limpieza de manchas y colores lineales. 5 pruebas de API (sin ordenador, cola y entrega, programa antiguo no recibe fotos, petición automática y cuándo no, fallo con motivo, foto hecha en el momento). Programa del ordenador probado de extremo a extremo con una IA simulada: el modelo llega a 27 cm, base en el suelo, con colores por vértice. Sustitución de torchmcubes por scikit-image probada (malla cerrada, normales hacia fuera). Dependencias de Windows resueltas con paquetes precompilados. Falta: instalación y ejecución real en la laptop (aquí no hay GPU ni acceso a Hugging Face) |
| 3D en un paso: «Hacer foto» o «Fotos o vídeo» (galería o archivos), sin medidas (26 cm por defecto o un toque Pequeño/Normal/Grande), hasta 12 fotos o fotogramas de vídeo, la IA elige la mejor y pasa a ser la foto del plato | Implementado | Prueba de API (3 fotos, reducción a 1920 px, mejor foto sustituye a la primera, imagen no válida rechazada sin encolar). Elección de la mejor foto probada con rembg real (nítida frente a borrosa y cortada, en tres órdenes). Prueba en navegador a 390 px: 3 fotos y un vídeo WebM (12 fotogramas) subidos desde el panel y procesados por el programa del ordenador con IA simulada; sin errores. Falta con la IA real y fotos de móvil |
| 3D real desde vídeo con fotogrametría (COLMAP 4.2.1, BSD) en el ordenador: vídeo o 20+ fotos → COLMAP (puntos, cámaras, profundidad por GPU, Poisson, textura) → quitar la mesa y enderezar → GLB; con 1-19 imágenes o si falla, IA. Subida rápida: fotogramas sacados mientras el vídeo se reproduce (~2/s, hasta 48 a 1440 px) y subidos por tandas de 8; el ordenador consulta cada 5 s | Validado en la laptop con un plato sintético (falta un vídeo de un plato real) | Prueba física en la laptop (RTX 3070): `instalar.bat` descarga COLMAP 4.2.1; `probar-real.bat` con 40 vistas renderizadas de un plato con textura sobre una mesa → 3D con plato y comida completos, textura real, alto/ancho 0,33 (real 0,36), 2,8 MB, 13,5 min (1200 px, 3 iteraciones; con los valores por defecto 22 min). Corregido tras la prueba: el margen de la mesa se ajusta a su ruido (antes borraba el plato), el plato se centra donde miran las cámaras y su borde se busca por perfil de alturas, Poisson con recorte 5 (antes dejaba un hueco arriba), fusión con 3 píxeles. Limitación conocida: platos blancos muy lisos o brillantes pueden perder el borde. 56/56 pruebas automáticas (nueva: captura por tandas, 22 imágenes → 3D real, 5 → IA, el ordenador indica qué motores tiene, respaldo a IA marcado como IA, cancelar). Prueba en navegador a 390 px: vídeo de 30 s → 48 imágenes subidas en 8 peticiones en ~8 s y trabajo «3D real» en cola; sin errores. Limpieza probada con escenas sintéticas en el formato exacto de `mesh_texturer` (plato de 26 cm sale a 0,26 m, base en y = 0, textura conservada). Comandos y opciones de COLMAP comprobados contra su código fuente 4.2.1. Falta: instalar COLMAP en la laptop y un vídeo real de un plato |
| Más realismo en el 3D real: la superficie se calcula solo sobre el plato (nube recortada, Poisson profundidad 10), se quita la mesa y se cierra el lateral del plato hasta la mesa, la textura se hace solo del plato a la resolución de las fotos (hasta 2000 px; vídeo subido a 1920 px), relleno del fondo del atlas (sin puntos negros) y modelo sin iluminar (KHR_materials_unlit) para ver los colores fotografiados | Validado en la laptop con el plato sintético (falta un vídeo real) | Prueba física con las mismas 40 vistas: 134.675 triángulos en el plato (antes ~43.000), textura solo del plato, 3,2 MB, unos 14 min. Comparación visual con la foto original en model-viewer: colores y forma fieles; sin iluminar se ve más fiel que iluminado. Corregido durante la prueba: lectura de PLY con recuento de caras `int` (salida de Poisson), orientación coherente del lateral y contorno suavizado. Pruebas automáticas: 56/56 (en una de 9 ejecuciones falló una prueba que no se repitió; pendiente de identificar) |
| Escaneo guiado en el panel: cámara en vivo, solo fotos nítidas (descarta las movidas por varianza del laplaciano), hasta 48 a 1920 px, subida por tandas mientras se escanea, anillo de la vuelta con la brújula del móvil (si la hay), pantalla encendida durante el escaneo; «Grabar vídeo» y «Subir» siguen como alternativas | Implementado, sin probar en móvil real | Prueba en navegador (390 px) con cámara simulada que da la vuelta al plato de prueba: 12 fotos en 7 s, «Listo» activo desde 20, 22 imágenes subidas en 3 tandas y trabajo «3D real» en cola; sin errores. Falta: probarlo en iPhone y Android (permiso de cámara y brújula) |
| App de escritorio «Gastro IQ Motor» en el ordenador: cola de peticiones, procesar una o todas, progreso y registro, revisión en 3D antes de publicar (publicar, repetir con IA, devolver a la cola, descartar), historial, interruptores de procesado y publicación automáticos; acceso directo en escritorio y menú Inicio, sin consola. Servidor: `GET /api/worker/queue`, elegir petición en `claim`, `keep`, `release` y descarte con motivo | Implementado; falta probarlo en la laptop | 57/57 pruebas automáticas (nueva: cola, elegir petición, reservada no se repite, mantener, devolver, descartar con motivo, sin clave 401). Prueba en navegador de la app con el servidor local y el motor en modo prueba: 3 peticiones → procesar una → revisar en 3D → publicar (el plato queda con modelo) → procesar todas → descartar (historial con el motivo) → devolver a la cola; sin errores. Seguridad local comprobada con curl: otro Host → 421, acción sin cabecera → 403, archivos fuera de la lista → 404 |
| Realismo y AR (tras el primer escaneo real, un plátano en un plato): (1) solo escaneo guiado, en dos vueltas (arriba y baja, con inclinación y brújula del móvil si las hay; «Listo» tras la primera vuelta completa); (2) plato completado por simetría (anillos planos sin puntos se rellenan a su altura antes de la superficie); (3) carta y app sin vista desde abajo (cámara hasta 82°); (4) modelos sin extensiones obligatorias (vértices sin cuantizar, textura JPEG, máx. 120.000 triángulos) y migración única de los ya publicados; Android abre primero Scene Viewer; (5) el 3D automático con IA al subir una foto queda desactivado (AUTO_FOTO_3D=1 lo reactiva); (6) la app guarda fotos y modelo de los últimos 8 trabajos | Implementado; falta la prueba física en móviles | 59/59 pruebas automáticas (nuevas: modelo subido sin extensiones obligatorias y con JPEG; migración única que conserva el tamaño). Escaneo guiado en navegador con cámara simulada: sin otras opciones, 24 fotos → «Vuelta 2 de 2 · más baja» y «Listo» activo; 24 imágenes subidas y 3D real en cola. Relleno del plato probado con la nube real de la laptop y una cuña quitada a propósito (815 puntos añadidos solo en anillos de plato). Carta: cámara limitada a 82° y modos «scene-viewer webxr quick-look». App: publicar y descartar dejan copia en historial. Pendiente: probar AR en Android y iPhone con un modelo nuevo y repetir el plátano |
| Motor RealityScan (Epic, CLI sin ventana) en el ordenador: alinea las fotos, crea la superficie y exporta cámaras (XMP) → nuestra limpieza deja solo el plato (cámaras XMP, lateral cerrado) → RealityScan texturiza solo el plato → enderezar → GLB sin iluminar. Si falla: COLMAP; si falla: IA. Fotos negras o vacías se descartan antes (y el escaneo guiado ya no guarda las del arranque de la cámara). `probar-real.bat` (RealityScan) y `probar-real-colmap.bat` para comparar con las mismas fotos | Funciona en la laptop (RealityScan 2.2 instalado) | Prueba manual 14-12 con las 30 fotos reales del plátano: 61 s en total (COLMAP tardaba ~9 min), 150 000 triángulos, 3,9 MB; plato llano crema conservado (detectado por la mediana de altura por anillos) y mesa fuera. Corregido en la prueba: triángulos de relleno de RealityScan, caras con aristas compartidas por más de dos caras (hacían fallar el texturizado) y exportar la escena con color (también lo hacía fallar). Quedan: algún hueco bajo los plátanos y una franja de madera en el borde. 59/59 pruebas del servidor. Pendiente: prueba física en la carta y en AR |
| Notebook TripoSR para Colab | Implementado, sin validar | No se ha ejecutado: requiere Colab. Comandos según el `run.py` oficial |
| AR en iPhone (AR Quick Look) | Pendiente — prueba física | |
| AR en Android (WebXR / Scene Viewer) | Pendiente — prueba física | |
| Escanear los 5 platos reales con el escaneo guiado | Pendiente | Solo hay uno real (plátano, 14-12) |
| 3D con IA desde una foto (TripoSR) con un plato real de punta a punta | Pendiente | Instalado y validado en la laptop; falta un plato real |
| 3D real con la laptop (GPU NVIDIA) | Validado con un plato | RealityScan: 61 s; COLMAP: ~9 min. Ver fila del motor RealityScan |
| Tabla comparativa de motores (RealityScan, COLMAP, IA) | Pendiente | Plantilla en `docs/3D_ENGINE.md`; falta rellenarla con 3–5 platos |

## Decisiones

- 14-12-2026 · El propietario elige RealityScan (Epic) como motor del 3D real en su laptop, manteniendo el escaneo guiado y la app; COLMAP queda de respaldo. Licencia propietaria, gratis por debajo de 1 M USD de facturación anual; la acepta el propietario al instalarlo.
- 14-12-2026 · Primer escaneo real (plátano): el propietario quiere un solo camino, el escaneo guiado, y centrarse en que el modelo sea perfecto; que no se vea desde abajo y que la AR no falle. Se quitan «Grabar vídeo», «Subir vídeo o fotos», la IA con la foto del plato y el 3D automático al subir una foto.
- 14-12-2026 · El propietario quiere control y visibilidad: app de escritorio en su laptop para ver las peticiones, procesar cuando decida y revisar cada modelo antes de publicarlo. Por defecto no procesa ni publica sola.
- 14-12-2026 · El propietario pide más realismo. Los modelos de fotogrametría se muestran sin iluminar (la textura ya trae la luz real); los de IA siguen iluminados. Las imágenes del vídeo suben a 1920 px (más peso de subida a cambio de textura más nítida).
- 14-12-2026 · El 3D de IA desde una foto no se parece al plato real y el vídeo tarda en subirse. El propietario elige «Vídeo → 3D real (fotogrametría)»: COLMAP 4 en su laptop (BSD; hace todo el proceso solo, sin OpenMVS, que es AGPL). La IA queda para una sola foto y como respaldo. La subida se rehace: fotogramas más pequeños, extracción durante la reproducción y subida por tandas.
- 13-12-2026 · El propietario pide subir platos y fotos con almacenamiento persistente ya en la Fase 0. Se crea un servidor de laboratorio de **un solo restaurante** (Express + PostgreSQL) en lugar del monolito Next.js multiempresa del plan. Se migrará en la Fase 2. Los archivos van en la base de datos (bytea) para no depender de un almacenamiento externo; con más de unos cientos de MB se moverán a almacenamiento compatible con S3.
- 13-12-2026 · Repositorio público para poder usar GitHub Pages gratis.
- 14-12-2026 · El propietario pide simplificar: sin escribir medidas y poder subir foto, varias fotos o vídeo desde el móvil o archivos. Tamaño por defecto 26 cm; la grabación con Meshroom/KIRI solo aparece como opción avanzada si están configurados.
- 13-12-2026 · El propietario descarta Meshroom (descarga de 10 GB) y elige el flujo más simple: 3D desde una foto con TripoSR en su laptop. Meshroom queda como opción avanzada. La carta avisa de que el modelo es de IA.
- 13-12-2026 · El propietario autoriza adelantar los usuarios del equipo (antes previstos tras la Fase 1): correo y contraseña por persona, invitaciones por enlace sin envío de correos, dos niveles (propietario y equipo). Sigue siendo un solo restaurante.
- 13-12-2026 · Diseño: el restaurante elige estilo, letra y colores. Fuentes alojadas en el propio servidor (no Google Fonts, por protección de datos en la UE); no se puede guardar un diseño con texto ilegible (contraste < 4,5:1); precios y alérgenos mantienen tamaño mínimo.
- 13-12-2026 · Idioma y moneda: se detectan por el idioma/región del móvil del visitante (no por IP) con selector manual; el precio oficial queda en EUR y se muestra un aproximado con tipos del BCE.
- 13-12-2026 · El propietario descarta pagar KIRI por ahora y pide una opción gratuita integrada: el motor principal pasa a ser su laptop con Meshroom (fotogrametría local). KIRI queda como opción de pago desactivada.
- 13-12-2026 · El propietario elige KIRI Engine para escanear dentro de la app (Scaniverse no ofrece integración para web). Coste: 1 USD por escaneo; compra mínima de 500 créditos. Se usa con los créditos gratuitos y un límite mensual; no se compran créditos sin su autorización.
- 13-12-2026 · El propietario pide que editar sea más sencillo: se edita desde la propia carta cuando hay sesión; la contraseña la crea él con un enlace de un solo uso en lugar de configurarla en Render.

## Pruebas ejecutadas

- Automáticas: `apps/server/test/*.test.mjs`, 59/59 correctas (15-12-2026).
- Navegador local (Chrome headless, 390×844): panel, escaneo guiado con cámara simulada, carta, diseño, equipo; sin errores de consola.
- Producción: despliegues en Render correctos; los 7 modelos publicados se migraron a formato compatible con AR (sin extensiones obligatorias).
- Físicas: motor en la laptop (TripoSR, COLMAP y RealityScan) con el escaneo real del plátano; RealityScan da el mejor resultado (plato y plátanos con su color, mesa fuera). AR en móviles: sin probar.

## Qué falta (15-12-2026)

**Propietario (pruebas físicas)**
1. Escanear un plato nuevo con el escaneo guiado (dos vueltas) y procesarlo con la app «Gastro IQ Motor» (RealityScan).
2. Abrir ese plato en la carta desde el móvil y probar «Ver en mi mesa»: iPhone (AR Quick Look) y Android (Scene Viewer / WebXR). Si falla, anotar modelo de móvil y mensaje.
3. Escanear los 5 platos de la carta demo y sustituir los modelos provisionales.
4. Probar desde el móvil: modo edición, cámara de fotos, diseño de la carta y la invitación a un miembro del equipo.

**Desarrollo**
5. Calidad del 3D real: tapar los huecos bajo la comida y recortar la franja de mesa en el borde del plato.
6. Comprobar que el modelo de RealityScan sale a tamaño real (en metros) al publicarse en la carta.
7. Rellenar la tabla comparativa de motores (`docs/3D_ENGINE.md`) con los platos escaneados.
8. Comprobar con datos reales el traductor (MyMemory) y los tipos del BCE.

**Fase 1 — validación comercial**
9. Enseñar `restaurantes.html` a 5–10 restaurantes y revisar las respuestas del cuestionario en el panel.
10. Con esa validación, cerrar la Fase 0 y planificar la migración a la arquitectura del plan (Next.js, Drizzle, multiempresa).

**Opcional**
- KIRI Engine (de pago): solo con autorización expresa del propietario.

## 17-12-2026 · Laboratorio local de reparación de malla

Avance parcial del punto 5 para RealityScan y COLMAP antes de texturizar.
Se recorta una corona de mesa si hay un cambio de altura sostenido en el perímetro.
Se cierran huecos interiores pequeños y casi planos orientados hacia arriba.
Ocho pruebas sintéticas con NumPy superadas. Control de regresión sobre los 21
componentes del GLB de parrilla de una foto sin cambios propuestos. Ese GLB
es una aproximación y no valida la calidad de la fotogrametría.
Pendiente ejecutar el flujo completo en la laptop con un escaneo real, revisar
los colores de los rellenos y verificar las dimensiones físicas. Sin despliegue.

## 17-12-2026 · Calidad de textura, superficie y captura · PR 1

- RealityScan y COLMAP: el relleno de fondo del atlas usa la cobertura de los triángulos UV. Copia el color más próximo hasta 24 píxeles fuera de las islas sobre fondo negro, por bloques. Conserva los negros dentro de la textura y omite UV repetidas. Mantiene el material sin iluminación adicional. No sintetiza detalle faltante.
- Antes de texturizar, una pasada atenúa pequeñas variaciones de altura en caras casi horizontales. Excluye bordes abiertos, aristas no manifold, pendientes y la corona exterior. El desplazamiento vertical máximo es el menor entre 0,15 % del radio y 40 % del umbral de ruido.
- El motor evalúa miniaturas en escala de grises, nitidez central, contraste y exposición. Compara tomas consecutivas y limita descartes entre las válidas. Conserva al menos 20 si existen y al menos el 75 % de las válidas. Separa las copias para fotogrametría de las fotos de trabajo. La limpieza habitual al terminar sigue activa.
- IA directa, respaldo y repetición: hasta 12 candidatas por tramos y selección final con la máscara existente. Mantiene el índice original del ZIP incluso con huecos. Los tramos estiman cobertura temporal, no miden el ángulo real.
- Sin dependencias nuevas. Actualizar todos los archivos del motor juntos. Desde workers/reconstruction ejecutar python -m unittest discover -s ia y node --test seleccion-fotos.test.mjs.
- Evidencia local: 14 pruebas Python y 5 Node. La foto de parrilla obtuvo mayor puntuación que dos variantes artificiales (borrosa y sobreexpuesta). Pendiente comparar tiempo, malla, texturas, alineación y tamaño final con las mismas dos vueltas en la laptop. Sin validación física, despliegue ni cambios de servidor.

## 17-12-2026 · Perfil lateral y carga de la ficha

- Se conservan vistas diferentes de bajo contraste entre las fotos válidas. El cierre lateral usa el contorno exterior completo y dos niveles hacia la base, sin desplazar la silueta capturada. Un contorno abierto se deja intacto para no generar paredes internas. La base sigue siendo una estimación.
- Precarga de foto y GLB, precio aproximado en segundo plano, visor asíncrono. Respaldo con foto y reintento, selector Foto/3D, progreso, control de doble toque y aviso tras 15 s al abrir AR. WebXR primero donde esté disponible. Quick Look sigue convirtiendo en el dispositivo.
- En la ficha Prueba previa al cambio, Chrome remoto registró un fallo al crear WebGL. No demuestra el origen del problema en iPhone. Pruebas locales con geometría sintética y eventos de visor simulados. Falta cronometrar Quick Look y Android y escanear de nuevo con vistas bajas para comparar el perfil.

## 17-12-2026 · Bloques 4 y 5 · Móvil y escala

- El motor usa movil.mjs. Intenta 3,2 MB, admite menos de 5 MB y comprueba la cantidad real de triángulos y la variación máxima por eje (1,5 %). Reintenta desde el original. Si no alcanza los límites duros, devuelve error. Los reintentos aumentan el tiempo de proceso local. Conservar el módulo al actualizar la laptop.
- tools/prepare-model.mjs usa JPEG/PNG y corrige escala y apoyo tras simplificar. Reabre el binario antes de escribirlo y exige error de referencia, centrado y apoyo de hasta 0,5 mm. Es tolerancia numérica, no precisión física. El servidor conserva su propio preparador.
- Ensayo local con la parrilla aproximada, 37.251 triángulos. GLB del motor anterior 1.726.652 B y nuevo 1.599.868 B. Tras ejecutar prepareModel del servidor con 26 cm: 1.397.548 B y 1.339.156 B. Con 26 y 34 cm de referencia se obtuvieron 26 y 34 cm de base respectivamente, Y mínima cero, sin extensiones obligatorias. Referencias de ensayo, no medidas del plato. CLI también probado con 4,5 cm de altura y rechazo de diámetro negativo.
- Pruebas desde la raíz con las dependencias del motor instaladas: node --test workers/reconstruction/*.test.mjs apps/carta-lab/visor.test.mjs (14) y python -m unittest discover -s workers/reconstruction/ia (19).
- Validación manual en español: añadir &validarAR=1 al enlace de una ficha con id. Medir el lado mayor del conjunto físico completo, comprobar la referencia de captura (puede tomar 26 cm por defecto), comparar con la caja del visor. Colocar junto a una regla plana en AR, anotar la lectura sin zoom y repetir desde dos ángulos. La ficha calcula errores y duración de carga del visor, sin enviar los valores. Registrar aparte el tiempo hasta la aparición sobre la mesa y repetir en iPhone y Android. Sigue pendiente la validación física.

## 17-12-2026 · Captura lateral y modelos móviles (rama de prueba)

- Dos alturas separadas, pausa al cambiar de vuelta y comprobación de sectores contiguos. «Listo» requiere al menos 20 fotos de la segunda vuelta. Si falla la orientación se puede continuar por tiempo. Solo cuentan JPEG generados correctamente.
- El servidor conserva el GLB de detalle y genera una copia de textura JPEG para pantallas táctiles. Al arrancar revisa los escaneos existentes de al menos 300 KB. La copia se guarda en mobile_models y se elimina junto con su original. No se publica si pesa más o si alguna dimensión cambia más de 1,5 %. Hay consumo adicional de almacenamiento en Neon. No cambia el motor de fotogrametría.
- La precarga y el visor comparten URL. Añadir &detalle=1 a la ficha con parámetros fuerza el original. Si falla la copia se reintenta con el original. La apertura AR parte del gesto del usuario y recupera el botón si falla la conversión.
- Pruebas locales con PGlite y copias de dos GLB publicados. Platano pasó de 4 047 888 a 1 348 344 bytes (24 050 triángulos), Prueba de 906 044 a 560 116 (17 996). Texturas JPEG presentes, y mínima cero, variación por eje inferior al 0,08 % respecto al GLB original. Comprobados originales intactos y respuesta HTTP 304. Pruebas locales aprobadas en servidor (11), visor y motor JS (16), Python (19).
- Pendiente de probar una captura nueva de perfil y cronometrar en Safari/Quick Look y Android con la misma red, incluyendo apertura en frío, colocación horizontal y comparación con regla. La reducción de bytes no mide latencia ni valida la escala física. El arranque del servicio gratuito y la conversión a USDZ en el dispositivo aún pueden añadir demora.

## 17-12-2026 · Escanear con vídeo

El panel analiza el flujo de cámara en vivo, sin audio ni fichero de vídeo. Solicita 3840 × 2160 a 30 fps como preferencia. El navegador negocia la resolución real. El usuario da dos vueltas a distinta altura y el móvil conserva un candidato de alta resolución por ventana. Se comparan enfoque, exposición y diferencias visuales de la región central, con 30 sectores por vuelta y selección temporal si no hay brújula. El aviso de vistas parecidas es heurístico y no estima poses de cámara. Se puede finalizar desde 27 vistas laterales distribuidas tras la primera vuelta completa.

Se envían como máximo 60 JPEG de hasta 1920 px por el lado largo, en tandas de ocho. Se mantiene la interfaz del motor y la revisión manual del modelo. No se requiere actualizar la aplicación de escritorio para recibirlos. No se ha añadido importación de vídeos de la galería.

Validación local con 16 pruebas del servidor, 16 del visor y motor JS y 19 de Python. Chromium con flujo sintético y reloj acelerado produjo 60 JPEG y liberó la cámara tanto con orientación simulada como sin sensores ni requestVideoFrameCallback. Una prueba independiente en PGlite confirmó los 60 índices y el orden en la cola real con un motor simulado. Falta comparar un plato físico en móvil con la versión anterior, revisar los laterales y comprobar tiempos y escala en AR.

## 17-12-2026 · Perfil experimental de botella redonda

Activación explícita desde 3D en el panel para envases verticales de sección circular. Medir diámetro máximo y altura hasta el tapón en centímetros. El modo requiere que el ordenador haya comunicado soporte de botella y fotogrametría. Las dos vueltas cubren primero el tapón y los hombros y después la etiqueta y la base. El modelo se ajusta por secciones antes de aplicar la textura de las fotos. No usar para asas, botellas planas o asimétricas. Los reflejos y la transparencia dificultan recuperar la textura.

Actualizar juntos gastro-worker.mjs, ia/limpiar_escena.py e ia/botella.py en workers/reconstruction y reiniciar la aplicación de Windows. Motor 0.7.0. El servidor añade scans.bottle al arranque y comprueba la altura antes de asociar el GLB. No hay publicación automática de alternativas de IA en modo botella.

El GLB publicado de Prueba medía 26 × 74,6 cm (diámetro y altura), la ficha indicaba 26 × 6,8 cm. Ninguna de estas medidas se ha tomado como medida física confirmada. Ensayo de geometría aislada a partir del GLB existente, 24.832 triángulos y volumen cerrado. No se modificó el plato publicado. Sin fotogramas de la última captura en el servidor. Pruebas locales de servidor (17), JS de motor y visor (16), Python (22). Los adaptadores de limpieza se probaron con PLY y OBJ sintéticos. Sin mesa suficiente se rechaza el ajuste. Pendientes una reconstrucción con los programas de Windows y fotos originales o una nueva grabación, revisar etiqueta y tapón y medir en AR.

## 18-12-2026 · Reprocesar una botella del historial sin publicar

Con el motor actualizado y la GPU libre, abrir workers/reconstruction/revisar-botella.bat. Introducir el número del escaneo, diámetro máximo y altura con tapón en centímetros. También se puede ejecutar desde workers/reconstruction con node gastro-worker.mjs --revisar-botella ID DIAMETRO ALTURA. El módulo historial-botella.mjs usa la carpeta app/historial del directorio de trabajo. Requiere una copia única con al menos 20 imágenes válidas. El historial conserva como máximo ocho trabajos y el sistema puede limpiar la carpeta temporal. Si no queda copia será necesaria otra captura.

Se trabaja en una copia temporal. El motor intenta RealityScan y después COLMAP si está instalado. El resultado queda en revisiones dentro del directorio de trabajo. No se publica, no se sustituye el original y no se modifica la cola. Prueba con reconstrucción simulada, validación de escala, conservación de originales y limpieza tras error. 17 pruebas JS del motor y visor, 17 del servidor y 22 de Python. Sin validación del lanzador en Windows ni acceso al historial físico de la laptop.

## 18-12-2026 · Acabado del perfil de botella

Se filtra el radio preservando el diámetro y los escalones detectados en el tapón. Se calculan normales comunes donde las caras comparten posición y se mantienen planas las tapas. El atlas recibe contraste local limitado a 11 niveles por canal en los bordes. Las botellas usan material PBR opaco no metálico con rugosidad 0,42, estimada y no medida. Los demás platos mantienen su configuración de iluminación. No se eliminan reflejos ya presentes en las fotos ni se simula refracción.

Ensayo local sobre la geometría ajustada y textura recuperada de Prueba, en escala normalizada. El GLB del motor dio 24.832 triángulos y 705.140 bytes. Al pasar por la preparación del servidor y la variante móvil quedaron 702.748 y 478.108 bytes respectivamente, en ambos con normales, textura y rugosidad conservadas. El visor de comparación usa una simulación propia de luz. 25 pruebas Python, 17 JS de motor y visor y 17 de servidor. Pendiente nueva captura, evaluación de letra pequeña, iluminación real en los visores AR y calibración física.

## 21-12-2026 · Motor 0.7.1 y actualizaciones de escritorio

La instalación inicial desde 0.6.0 o 0.7.0 se hace una vez con el ZIP de 0.7.1 para Windows, con el motor apagado. El acceso directo sigue usando gastro-worker.mjs --app. El lanzador inicia motor.mjs. El modo de consola y la revisión local funcionan sin buscar actualizaciones.

El interruptor de actualizaciones se guarda aparte de la cola y la publicación. Por defecto consulta GitHub al abrir la app y cada seis horas. Si hay una versión superior, descarga los 13 archivos permitidos, valida sus hashes SHA-256 y la sintaxis JS y espera a que el motor no tenga trabajos activos ni peticiones manuales. Al reiniciar conserva la configuración y las revisiones en disco. Un fallo de instalación o de inicio antes de recibir la señal del servidor local restaura la copia anterior. Un fallo posterior de reconstrucción no activa esa recuperación. Se conserva el respaldo en la instalación. Una versión que falló al arrancar se omite hasta la siguiente versión.

Para publicar desde workers/reconstruction, actualizar VERSION en motor.mjs, ejecutar node generar-version.mjs, revisar estable.json, probar y promover el commit completo a la rama motor-estable. Los cambios normales en main no se instalan. La confianza depende del acceso de escritura al repositorio de GitHub y HTTPS. Los hashes verifican integridad, no son una firma independiente. No añadir secretos al canal. Un cambio de dependencias, del lanzador, del módulo actualizaciones.mjs o de la lista permitida requiere instalador nuevo.

23 pruebas JS del motor y visor en Linux, incluidas seis de actualización con descargas simuladas, reinicio y recuperación. Pendiente validar el lanzador en el Windows de destino.

## 21-12-2026 · Motor 0.8.0 y visualización en mesa

- Botellas redondas. Ajuste del eje con pesos por sector y error, anillos adaptativos con desviación radial máxima de 0,2 % frente al perfil filtrado. Los laterales incompletos de los platos se prolongan con cuatro tramos hasta la mesa.
- Acabado. El mapa de rugosidad estima el brillo a partir del contraste y la luminosidad. Los escaneos texturizados de platos también usan iluminación PBR. No se identifica el material físico exacto ni se simula la refracción del vidrio.
- Móvil. Objetivo de 13.500 triángulos y texturas de hasta 896 px para nuevas copias. Se conserva el GLB de detalle y se descarta la copia si cambia alguna dimensión más de 1,5 %. Las copias anteriores no se sobrescriben.
- Safari. Para copias móviles compatibles, HEAD /quick/:id.usdz prepara en memoria un USDZ en metros con texturas JPEG, sin extensiones externas. Se ofrecen rangos de bytes. Si la comprobación falla, se mantiene la conversión del visor. Android conserva WebXR y Scene Viewer.
- Validación local en Linux. 27 pruebas Python, 24 de motor y visor JS y 19 de servidor. OpenUSD abrió y validó el plato de 26 cm y una botella sintética de 10 × 30 cm con base en cero. El GLB móvil del plato pasó de 639448 a 498188 bytes. No se han medido tiempos en dispositivos físicos.
- Para validar, abrir la app de escritorio 0.7.1 con actualizaciones activadas y pulsar Buscar actualización. Verificar 0.8.0 y generar una nueva captura. En la ficha del producto añadir &validarAR=1 para comparar el tamaño con una regla. Quedan pendientes la laptop Windows, el escaneo físico y la colocación en iOS y Android.

## 22-12-2026 · Visor y motor 0.9.0

En la carta y el panel, la vista inicial se adapta a la altura y al ancho de la malla. Límite polar de 75° para comida y 89° para geometrías altas de base aproximadamente circular (altura/diámetro ≥ 1,37 y profundidad similar al ancho). Sin límite de azimut. La aproximación por proporciones puede confundir objetos altos. En escritorio se usa la categoría de captura. Sombras de contacto, exposición y suavidad dependen de la forma.

En WebXR, tras colocar el producto, el adaptador del model-viewer local oculta la pieza al superar el ángulo y la recupera un grado por debajo. El usuario mantiene el control de la cámara. Revisar el adaptador al cambiar la versión de model-viewer. En Quick Look y Scene Viewer la página ofrece orientación y el visor nativo controla la vista.

El motor comprime destellos claros locales y reduce dobles reflejos en las zonas claras. La app de escritorio retiene para revisión automática asistida los resultados con alertas de proporción de botella, malla, textura, sobreexposición o sustitución por IA. El análisis de bordes está pensado para una sola primitiva de fotogrametría. Los umbrales son heurísticos. El modo clásico de consola registra las alertas y conserva su publicación directa.

75 pruebas automáticas en Linux. En Chromium con el visor y los modelos publicados, se pidió una inclinación de 115° y se obtuvieron 75° en el omelette y 89° en la botella. El omelette pasa la comprobación local. Al contrastar la botella publicada con las medidas de su ficha en modo botella se detecta la discrepancia de altura. WebXR probado con matrices simuladas. Pendientes la prueba en mesa y la instalación Windows.

## 22-12-2026 · Motor 0.10.0, captura en 4K y AR

- La cámara guiada negocia la resolución máxima expuesta por la pista trasera y muestra el tamaño recibido y el de salida. El panel limita el lado mayor a 4096 px, sin ampliar fuentes pequeñas. La captura guiada mide también el detalle de un recorte a resolución nativa. La galería compara tres muestras por tramo y descarta vistas repetidas, desenfocadas o mal expuestas. Se requieren 20 vistas útiles en vídeo.
- El flujo principal envía JPEG por tandas de tres y entrega el ZIP progresivamente. El motor usa resolución completa en RealityScan y hasta 4096 px para características, fotos, profundidad y fusión de COLMAP. Se mantienen los límites explícitos de configuración. COLMAP reintenta la profundidad a 2048 cuando se detecta falta de memoria. Meshroom y KIRI avanzados conservan el flujo anterior.
- El optimizador intenta primero texturas de 4096, luego reduce calidad y geometría según peso y tolerancia dimensional. La copia para móvil continúa separada. GLB y USDZ admiten reanudación por rangos. Se reduce la precisión decimal del USDZ a 0,01 mm en posición.
- Validación en Linux. 21 pruebas de servidor, 29 de motor y visor JS, 28 Python. Extracción en Chromium con vídeos sintéticos UHD y Full HD, más prueba de formatos verticales y horizontales en PGlite hasta la extracción del ZIP. El USDZ del omelette pasó de 1293224 a 1097326 bytes sin errores de OpenUSD. Pendiente ejecutar la reconstrucción en la GPU de la laptop y medir la apertura física en mesa.

## 22-12-2026 · Vista Objeto de la carta

El botón Objeto y el parámetro objeto=1 amplían el visor existente sin descargar otro modelo. Se mantienen órbita, zoom y acceso a la mesa. El control de restablecer recupera la vista inicial y la cruz devuelve a la ficha. Los límites son propios de Gastro IQ. La pestaña Objeto de Quick Look sigue bajo control de iOS.

11 pruebas del visor y comprobación en Chromium móvil simulado con los GLB publicados del omelette y la botella. Ante una petición de 115° se detienen en 75° y 89°. Restablecer vuelve a 45° y 72°. Falta probar en Safari físico.
