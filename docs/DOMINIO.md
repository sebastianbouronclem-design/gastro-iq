# Dominio propio

Hoy la web está en `https://gastro-iq.onrender.com`. El servidor ya está preparado: al cambiar `PUBLIC_URL`, quien llegue por la dirección de Render (páginas y QR ya impresos) pasa al dominio nuevo. El motor de la laptop sigue usando la dirección de Render y no hay que tocarlo.

**Lo compra el propietario** (cuesta dinero). Comprobado el 28-12-2026: `gastroiq.com` es de otra empresa (salud digestiva); `gastro-iq.com` y `gastroiqperu.com` no constan registrados. Los `.pe` se consultan en punto.pe. Antes de comprar conviene buscar el nombre en Indecopi.

## Pasos, en este orden

1. **Render** → servicio `gastro-iq` → *Settings* → *Custom Domains* → añadir el dominio. El plan gratuito incluye dos y el certificado.
2. **Registrador**: crear los registros DNS que indique Render y quitar los `AAAA`. Volver a Render y pulsar *Verify*.
3. **Google Cloud**, proyecto `gastro-iq`: añadir `https://DOMINIO/auth/google/vuelta` en *Clients* → *Authorized redirect URIs*, **sin quitar la de Render**; añadir el dominio en *Branding* y cambiar ahí la página principal y la de privacidad.
4. Comprobar en el panel que no queda ningún escaneo «Enviando»: las fotos sin enviar se guardan en el móvil por dirección web y no pasan a la nueva.
5. **Render** → *Environment* → `PUBLIC_URL=https://DOMINIO`. Se publica solo.
6. Comprobar: la carta y `/entrar` en el dominio, una entrada con Google, un QR antiguo y que el motor sigue conectado. Cada persona tendrá que entrar una vez más y volver a activar los avisos.

**No desactivar nunca la dirección de Render** (*Render Subdomain*): los QR impresos con ella dejarían de funcionar, y el motor también.
