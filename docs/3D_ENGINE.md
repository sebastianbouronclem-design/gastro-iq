# Motor 3D — Fase 0

Objetivo de la fase: comprobar qué vía da modelos fieles, ligeros y a escala real para cada tipo de plato, y que se ven bien en 3D y AR en iPhone y Android.

## Cómo funciona ahora (motor 0.18)

1. **Tapete** (`tools/make-tapete.py`). Anillo de 24 marcadores alrededor del plato y otros mayores en los extremos. Papel mate, impresión al 100 %.
2. **Captura** (`apps/server/public/panel/captura.mjs`, `tapete.mjs`). De los marcadores se obtiene la posición de la cámara y se cubren tres alturas: 54–80° (16 vistas), 33–52° (24) y 14–31° (24). Fotos de hasta 2880 px.
3. **Situar el tapete** (`ia/perfil.py`). Con las cámaras de RealityScan (XMP) o COLMAP se triangulan las esquinas y se ajusta una semejanza robusta: mesa en y = 0, metros, frente del plato hacia +z. Si el error pasa de 2 mm, se usa el proceso antiguo.
4. **Vajilla** (`ia/reparar_plato.py`). `contorno_exacto` ajusta círculo, óvalo o superelipse; `perfil_superior` mide la cara de arriba; `rehacer_vajilla` asienta el ruido, sustituye el borde a partir del 93 % del radio, tapa agujeros y cierra el lateral. La comida que pisa o desborda el borde se conserva. Si no hay un borde regular (hoja, tabla rota), se conserva lo observado.
5. **Textura**: RealityScan o COLMAP, sobre la malla ya limpia. Lo que ninguna cámara vio se pinta del tono del esmalte.
6. **Parecido** (`ia/calidad_3d.py`): media geométrica de detalle (SSIM), color y contorno en nueve vistas.

Banco de pruebas sin GPU: ver la tabla de evidencia en `PROJECT_STATUS.md`.

## Vías que se probaron en la fase 0

| Vía | Cómo | Necesita | Estado |
| --- | --- | --- | --- |
| 1. Fotogrametría propia | 30–60 fotos o vídeo → COLMAP / Meshroom en el worker | PC con GPU NVIDIA (CUDA) | Bloqueada: sin GPU disponible por ahora |
| 2. App de escaneo | El móvil genera el modelo (Scaniverse, KIRI Engine…) → `prepare-model.mjs` | Solo el móvil | Pendiente de escaneos |
| 3. IA desde una foto | TripoSR (demo de Hugging Face o CPU local) → `prepare-model.mjs` | Nada especial | Pendiente |

Los 5 modelos actuales de `apps/carta-lab/models` son **provisionales**: figuras simples a tamaño real generadas con `tools/make-placeholders.py`. Sirven para probar la carta, el visor y la AR, no la calidad del escaneo.

## Cómo escanear un plato (vía 2)

- **Luz:** difusa y uniforme (junto a una ventana sin sol directo). Sin sombras duras ni flash.
- **Fondo y superficie:** mesa mate con algo de textura (madera, mantel con dibujo). Evita superficies lisas brillantes o de un solo color.
- **El plato no se mueve.** Te mueves tú alrededor.
- **Recorrido:** 2–3 vueltas completas a distintas alturas (a la altura del plato, a 45° y casi desde arriba), despacio y a 30–50 cm.
- **Cobertura:** que se vea el borde del plato en todo momento; no cortes partes.
- **Platos difíciles:** salsas brillantes, sopas, cristal y cubiertos metálicos suelen fallar. Anota el resultado igualmente: es información útil.
- **Exporta como malla GLB** (no como "splat" o nube de puntos).
- **Mide** el diámetro del plato (o largo × ancho si es rectangular) y la altura del plato montado.

## Preparar el modelo

```bash
cd tools && npm install
node prepare-model.mjs --in escaneo.glb --out ../apps/carta-lab/models/<id>.glb --diameter-cm <cm>
```

Opciones útiles:

- `--up z` si el modelo sale tumbado (algunos programas usan Z como vertical).
- `--flip` si sale boca abajo.
- `--texture 1024` y/o `--simplify 0.5` si pesa más de 5 MB.
- `--height-cm <cm>` si no hay diámetro fiable.

El script escala a tamaño real, centra el modelo, apoya la base en el suelo y comprime texturas a WebP. Al final imprime medidas, triángulos y peso.

## iOS y Android

- **Android:** Model Viewer abre la AR con WebXR en Chrome o con Scene Viewer (Google Play Services for AR).
- **iOS:** Model Viewer genera el USDZ al pulsar «Ver en mi mesa» y abre AR Quick Look. Si algún modelo se ve mal en iPhone, la alternativa es pregenerar un USDZ y añadirlo con `ios-src`.
- La AR usa `ar-scale="fixed"`: el plato aparece a su tamaño real. Por eso la medida en `prepare-model.mjs` es obligatoria.

## Tabla comparativa (rellenar en las pruebas)

Fidelidad, textura y geometría de 1 (mala) a 5 (indistinguible del real).

| Plato | Vía | Fidelidad | Textura | Geometría | Escala correcta en AR | Tiempo de captura + proceso | Peso (MB) | iPhone OK | Android OK | Problemas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Hamburguesa | 2 | | | | | | | | | |
| Hamburguesa | 3 | | | | | | | | | |
| Pizza | 2 | | | | | | | | | |
| Pizza | 3 | | | | | | | | | |
| Sushi | 2 | | | | | | | | | |
| Sushi | 3 | | | | | | | | | |
| Pasta | 2 | | | | | | | | | |
| Pasta | 3 | | | | | | | | | |
| Postre | 2 | | | | | | | | | |
| Postre | 3 | | | | | | | | | |
