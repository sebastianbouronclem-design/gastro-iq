# Acceso, avisos y copias de seguridad

Versión 0.20 · 28 de diciembre de 2026. Código: `apps/server/rutas/acceso.mjs`, `lib/acceso/`, `lib/servicio/avisos.mjs`, `lib/servicio/copia.mjs`; `apps/server/public/panel/envios.mjs`, `avisos.mjs`, `sw.js`; `workers/reconstruction/app/servidor.mjs`.

## Quién entra y cómo

- El comensal nunca se registra: el QR abre la carta.
- Al panel solo entra quien tiene cuenta o invitación. Ni Google ni la contraseña crean accesos nuevos.
- `/entrar` sirve para todos. Quien trabaja en varios locales elige cuál abrir.
- Móvil perdido: «Más → Contraseña y sesión → Cerrar en los demás dispositivos» (en la administración, «Ajustes y QR → Tu sesión»). También deja de recibir avisos.
- 20 contraseñas fallidas de un mismo correo en 15 minutos bloquean la entrada con contraseña de ese correo durante ese rato, vengan de donde vengan. Las sesiones abiertas y Google siguen funcionando.

## Acceso con Google

Se activa con una variable en Render, `GOOGLE_CLIENT_ID`. Sin ella, el panel funciona solo con contraseña y el botón no aparece. **No hay ningún secreto de Google**: si la consola enseña un «client secret», no se usa ni se copia a ninguna parte.

**Activado el 28-12-2026** en el proyecto de Google Cloud `gastro-iq`, de la cuenta del propietario, sin facturación.

### Crear el identificador (una vez, el propietario)

1. [Proyecto nuevo](https://console.cloud.google.com/projectcreate) llamado `Gastro IQ`, separado del de ObradorIQ. No hace falta activar la facturación.
2. [Branding](https://console.developers.google.com/auth/branding): nombre `Gastro IQ`, correo de soporte, público **Externo**. Sin estas dos direcciones Google no deja publicar (paso 5): página principal `https://gastro-iq.onrender.com/restaurantes.html` y privacidad `https://gastro-iq.onrender.com/privacidad.html`. Sin logotipo: subir uno obliga a pasar la verificación de Google.
3. [Clients](https://console.developers.google.com/auth/clients) → *Create client* → **Web application**. En **Authorized redirect URIs**, exactamente: `https://gastro-iq.onrender.com/auth/google/vuelta`. *JavaScript origins* se deja vacío.
4. Copiar el **Client ID** (acaba en `.apps.googleusercontent.com`; es público) y ponerlo en Render como `GOOGLE_CLIENT_ID`.
5. [Audience](https://console.developers.google.com/auth/audience) → **Publish app**. En modo de prueba solo entran 100 correos apuntados a mano.

Con otro dominio hay que añadir su dirección en el paso 3 y cambiar `PUBLIC_URL`.

### Reglas

- Se va a la página de Google y se vuelve con la identidad firmada (`response_type=id_token`, `form_post`). Se comprueban firma, emisor, destinatario, caducidad y que la respuesta sea para ese navegador (`nonce`). No se carga nada de Google en nuestras páginas.
- La primera vez, la cuenta se une por correo solo si Google es quien da ese correo (Gmail, o Workspace del mismo dominio). Con otro correo hace falta abrir el enlace de invitación.
- Después manda `google_sub`, que no cambia ni se reutiliza. Un correo reciclado no hereda el acceso.
- La sesión dura 90 días en cada dispositivo. Mientras esté abierta, `/entrar` va directo al último panel usado; «Salir» permite cambiar de cuenta.
- Restablecer o quitar el acceso cierra las sesiones y desvincula Google.
- Quien tiene los dos pasos de Gastro IQ entra con contraseña y código. Quien solo usa Google los activa en su cuenta de Google.

## Envío de los escaneos

Las fotos se guardan en el móvil (IndexedDB) y no se borran hasta que el servidor confirma el escaneo completo. Al volver a abrir el panel, el envío sigue por donde iba. El servidor conserva 12 horas lo recibido a medias; si ya no lo tiene, el móvil lo manda entero. A los tres días se descarta. Hay que tener el panel abierto para que envíe: iPhone no permite hacerlo en segundo plano.

## Avisos

| Aviso | A quién |
| --- | --- |
| El 3D está listo, o hay que repetir el escaneo | Todo el equipo del local que los haya activado |
| Llevan diez minutos sin llegar fotos de un escaneo a medias | El mismo equipo |
| Hay un escaneo en cola y la laptop está apagada o en modo manual | Administración, como mucho cada media hora |

Cada persona los activa en su móvil (Ajustes, o tras escanear). En iPhone hay que poner antes el panel en la pantalla de inicio (iOS 16.4 o posterior). Las claves del servidor se crean solas y la privada se guarda cifrada con `SESSION_SECRET`.

## Copias de seguridad

El motor de la laptop guarda una copia al día en `C:\Users\<usuario>\Gastro IQ copias` (`COPIAS_DIR` la cambia). Conserva 14 días y la primera de cada mes durante un año. El panel de administración avisa si pasan tres días sin copia.

Incluye todos los locales: ajustes, platos, cuentas, estadísticas, fotos y modelos. No incluye las fotos de escaneos en curso ni los móviles apuntados a los avisos. Las contraseñas van cifradas con `SESSION_SECRET`: **si se pierde ese valor de Render, las contraseñas no se recuperan**, y cada persona entra con Google o con un enlace nuevo.

Restaurar, siempre en una base de datos vacía (el programa se niega si tiene datos):

```bash
cd apps/server
DATABASE_URL=postgres://… SESSION_SECRET=… node scripts/restaurar-copia.mjs "C:\Users\…\Gastro IQ copias" 2026-12-28
```

Después se cambia `DATABASE_URL` en Render por la nueva.
