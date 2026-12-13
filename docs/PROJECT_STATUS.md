# Estado del proyecto

**Versión:** v0.01 (en curso) · **Fase actual:** 0 — Laboratorio 3D y AR · **Coste acumulado:** 0 €

## Fase 0 — tareas

| Tarea | Estado | Evidencia / notas |
| --- | --- | --- |
| Estructura del repositorio y documentación base | Implementada | README, CLAUDE.md, docs/ |
| 5 modelos provisionales a tamaño real (hamburguesa, pizza, sushi, pasta, postre) | Implementada | `tools/make-placeholders.py`; medidas verificadas por script |
| Herramienta de preparación de escaneos (escala real, centrado, optimización) | Implementada | `tools/prepare-model.mjs`, probada con los provisionales (reescalado 27→30 cm correcto) |
| Generación de imágenes de los platos | Implementada | `tools/make-posters.mjs` (render con Chrome) |
| Carta web: categorías, ficha, visor 3D, botón AR, degradación a foto | Implementada | Probada en Chrome de escritorio a 390 px: carga sin errores de consola; plato inexistente muestra aviso |
| Publicación en GitHub Pages + QR por mesa | Validada | https://sebastianbouronclem-design.github.io/gastro-iq/ — despliegue con Actions correcto; ficha de pizza carga el modelo en la web publicada, sin errores de consola |
| AR en iPhone (AR Quick Look) | Pendiente — prueba física | Requiere publicar con HTTPS |
| AR en Android (WebXR / Scene Viewer) | Pendiente — prueba física | Requiere publicar con HTTPS |
| Vía 2: escaneo con app de los 5 platos | Pendiente | Requiere platos reales y móvil |
| Vía 3: TripoSR desde una foto | Pendiente | Requiere fotos de los platos |
| Vía 1: fotogrametría con GPU propia | Bloqueada | Sin PC con GPU NVIDIA disponible por ahora |
| Tabla comparativa de vías | Pendiente | Plantilla en `docs/3D_ENGINE.md` |

## Pruebas ejecutadas

- Automáticas (Chrome headless, viewport 390×844): carta carga 5 platos en 3 categorías; ficha de pizza carga el modelo (`loaded = true`); sin errores de consola; `?mesa=4` se conserva entre páginas; id inexistente muestra mensaje.
- Medidas de los 5 GLB comprobadas tras la optimización (base y altura en cm).
- Manuales / físicas: ninguna todavía.

## Próximos pasos

1. Abrir la carta en un iPhone y un Android y probar «Ver en mi mesa».
2. Escanear los 5 platos con una app gratuita y prepararlos con `prepare-model.mjs`.
3. Probar TripoSR con una foto de cada plato.
4. Rellenar la tabla comparativa y decidir la vía principal para la Fase 1.
