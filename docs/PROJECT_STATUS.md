# Estado del proyecto

**Versión:** v0.02 (en curso) · **Fase actual:** 0 — Laboratorio 3D y AR · **Coste acumulado:** 0 €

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

Variables en Render: `DATABASE_URL`, `SESSION_SECRET`, `PUBLIC_URL`, `NODE_VERSION`. **`ADMIN_PASSWORD` la define el propietario** en Render → servicio `gastro-iq` → Environment; sin ella el panel queda desactivado.

## Fase 0 — tareas

| Tarea | Estado | Evidencia / notas |
| --- | --- | --- |
| Estructura del repositorio y documentación base | Implementada | README, CLAUDE.md, docs/ |
| 5 modelos provisionales a tamaño real | Implementada | `tools/make-placeholders.py` |
| Herramienta de preparación de escaneos (CLI) | Implementada | `tools/prepare-model.mjs` |
| Carta web: categorías, ficha, visor 3D, botón AR, degradación a foto | Implementada | Probada en Chrome a 390 px sin errores |
| Publicación en GitHub Pages + QR | Validada | Despliegue con Actions correcto |
| Servidor de laboratorio (Node + Express + PostgreSQL) | Validada | Desplegado en Render; carga los 5 platos demo en Neon; `/api/menu` responde desde la base de datos |
| Panel: alta, edición y borrado de platos con foto y modelo GLB | Implementada | 9 pruebas de API (`npm test`) y prueba en navegador local: subida de foto + GLB, escala a 22 cm, vista previa 3D, aparece en la carta. En producción falta que el propietario ponga `ADMIN_PASSWORD` |
| Preparación automática del modelo al subirlo (escala real, orientación, WebP, ≤ 8 MB) | Implementada | Prueba automática: reescalado a 25 cm ± 0,3 |
| Fotos: 1200 px WebP sin metadatos | Implementada | Prueba automática (1600 → 1200 px) |
| Medición anónima (aperturas, vistas, pulsaciones AR, sesiones AR, errores) | Implementada | Prueba automática y en navegador local |
| Página para restaurantes + cuestionario con consentimiento | Implementada | Prueba en navegador local: respuesta guardada y visible en el panel |
| Guía de escaneo en la web | Implementada | `guia.html` |
| QR por mesa desde el panel | Implementada | Prueba automática |
| Notebook TripoSR para Colab | Implementado, sin validar | No se ha ejecutado: requiere Colab. Comandos según el `run.py` oficial |
| AR en iPhone (AR Quick Look) | Pendiente — prueba física | |
| AR en Android (WebXR / Scene Viewer) | Pendiente — prueba física | |
| Vía 2: escaneo con app de los 5 platos | Pendiente | Requiere platos reales y móvil |
| Vía 3: TripoSR desde una foto | Pendiente | Requiere fotos de los platos |
| Vía 1: fotogrametría con GPU propia | Bloqueada | Sin PC con GPU NVIDIA disponible por ahora |
| Tabla comparativa de vías | Pendiente | Plantilla en `docs/3D_ENGINE.md` |

## Decisiones

- 13-12-2026 · El propietario pide subir platos y fotos con almacenamiento persistente ya en la Fase 0. Se crea un servidor de laboratorio de **un solo restaurante** (Express + PostgreSQL) en lugar del monolito Next.js multiempresa del plan. Se migrará en la Fase 2. Los archivos van en la base de datos (bytea) para no depender de un almacenamiento externo; con más de unos cientos de MB se moverán a almacenamiento compatible con S3.
- 13-12-2026 · Repositorio público para poder usar GitHub Pages gratis.

## Pruebas ejecutadas

- Automáticas: `apps/server/test/api.test.mjs`, 9/9 correctas (carta desde la base de datos, sesión, subida y escala, validación de archivos, edición/ocultar/borrar con limpieza de archivos, CSRF, eventos, cuestionario, QR y ajustes).
- Navegador local (Chrome headless, 390×844): panel completo, carta con el plato nuevo, cuestionario, estadísticas, QR; sin errores de consola.
- Producción: despliegue en Render correcto; `/api/menu` devuelve los 5 platos desde Neon.
- Físicas: ninguna todavía.

## Próximos pasos

1. Propietario: poner `ADMIN_PASSWORD` en Render y entrar al panel.
2. Abrir la carta en un iPhone y un Android y probar «Ver en mi mesa».
3. Escanear platos reales y subirlos desde el panel.
4. Probar el notebook de TripoSR con una foto.
5. Enseñar `restaurantes.html` a 5–10 restaurantes (Fase 1) y revisar las respuestas en el panel.
