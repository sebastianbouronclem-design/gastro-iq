# Gastro IQ

Carta digital por QR para restaurantes, con cada plato en 3D y en realidad aumentada (AR) a tamaño real. Sin app ni registro para el comensal.

Este repositorio está en la **Fase 0 — Laboratorio 3D y AR**: una carta de prueba estática para validar que los platos se ven bien en 3D y en AR en móviles reales, antes de construir la plataforma. El plan completo está en *Gastro IQ — Master Development Plan v2.1* y el estado en [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md).

## Estructura

```
apps/carta-lab/        Carta de prueba (HTML + JS sin build)
  index.html           Carta: categorías y platos
  plato.html           Ficha del plato: visor 3D + botón «Ver en mi mesa» (AR)
  menu.json            Datos de la carta (platos, precios, alérgenos, medidas, modelo)
  models/*.glb         Modelos 3D en metros, base en el suelo (y = 0)
  posters/*.webp       Imagen de cada plato (miniatura y respaldo si falla el 3D)
  vendor/              Model Viewer (Google, open source), servido desde el propio sitio
tools/
  prepare-model.mjs    Prepara un escaneo: escala real, centrado, optimización para móvil
  make-posters.mjs     Genera las imágenes de los platos a partir de los modelos
  make-placeholders.py Genera los 5 modelos provisionales
  qr.mjs               Genera el QR de la carta o de una mesa
docs/
  PROJECT_STATUS.md    Estado de la fase y próximos pasos
  3D_ENGINE.md         Vías de captura, guía de escaneo y tabla comparativa
.github/workflows/     Publicación automática en GitHub Pages
```

## Probar en local

Necesitas Node 20+ y Python 3.

```bash
cd apps/carta-lab
python3 -m http.server 8000
# abre http://localhost:8000  (añade ?mesa=4 para simular el QR de una mesa)
```

En el ordenador verás el visor 3D. La AR solo aparece en móviles compatibles y con HTTPS, así que para probarla hay que publicar (siguiente apartado).

## Publicar gratis en GitHub Pages (HTTPS)

1. Sube este repositorio a GitHub (puede ser privado si tu plan lo permite para Pages; si no, público).
2. En el repositorio: **Settings → Pages → Source: GitHub Actions**.
3. Cada `push` a `main` publica `apps/carta-lab` en `https://<usuario>.github.io/<repositorio>/`.
4. Genera el QR:

```bash
cd tools && npm install
node qr.mjs https://<usuario>.github.io/<repositorio>/ qr-carta.png
node qr.mjs "https://<usuario>.github.io/<repositorio>/?mesa=4" qr-mesa-4.png
```

## Añadir un plato escaneado

Resumen (la guía completa está en [`docs/3D_ENGINE.md`](docs/3D_ENGINE.md)):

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
