# Instrucciones para agentes (Claude, ChatGPT u otros)

Lee esto antes de tocar el repositorio.

1. El plan maestro es *Gastro IQ — Master Development Plan v2.1*. El estado real está en `docs/PROJECT_STATUS.md`: léelo al empezar y actualízalo al terminar cada bloque.
2. Fase actual: **0 — Laboratorio 3D y AR**. El propietario autorizó el 23-12-2026 el piloto multirrestaurante en apps/server con superadministración, cuentas por invitación, permisos y diseño independiente. Conserva el restaurante original en la raíz. Cada local nuevo usa /r/<slug>/ y un esquema PostgreSQL independiente. Prueba el aislamiento con dos locales antes de integrar cambios de acceso.
3. Presupuesto de servicios: 0 €. No actives nada que pueda generar cargos. KIRI Engine (escaneo 3D, `apps/server/lib/kiri.mjs`) está integrado con los créditos gratuitos de alta y un límite mensual; comprar créditos (mínimo 500 créditos = 500 USD según su web) requiere autorización expresa del propietario.
4. Antes de añadir una herramienta, revisa su licencia y la de sus dependencias. Las fuentes de la carta se alojan en `apps/carta-lab/fonts` (licencia OFL); no cargues fuentes ni recursos desde Google u otros terceros. Excluidas para uso comercial: TRELLIS / TRELLIS.2 (dependencias NVIDIA no comerciales) y Hunyuan3D (licencia excluye la UE).
5. Modelos 3D: GLB en metros, +Y arriba, base en y = 0, centrados en planta, < 5 MB. Prepáralos siempre con `tools/prepare-model.mjs` y la medida real.
6. La carta (`apps/carta-lab`) no tiene build: HTML, CSS y JS de módulos. Inserta texto con `textContent`, nunca `innerHTML`.
7. Los alérgenos los aporta el restaurante. Nunca afirmes que un plato es seguro para una persona alérgica.
8. No declares nada terminado sin evidencia. Distingue pruebas automáticas, manuales, físicas y pendientes.
9. Ramas: `main` estable, `feature/*` y `fix/*` para cambios. Commits pequeños y descriptivos. No sobrescribas trabajo ajeno.
10. Antes de subir cambios del servidor: `cd apps/server && npm test` (PGlite en memoria, sin base de datos externa).
11. Motor 3D principal (decisiones del propietario, 13 y 14-12-2026), en el ordenador del propietario (`workers/reconstruction`): con el **escaneo guiado** del panel (único camino de captura desde el 14-12-2026; dos vueltas, solo fotos nítidas), **3D real por fotogrametría**: con **RealityScan** de Epic Games si está instalado (decisión del propietario 14-12-2026; licencia propietaria gratuita con menos de 1 M USD de facturación anual, aceptada por el propietario; se usa por su línea de comandos) y, si no o si falla, **COLMAP 4** (licencia BSD; sin OpenMVS, que es AGPL); con una sola foto o si la fotogrametría falla, **TripoSR** (licencia MIT). Meshroom queda como opción avanzada. El programa se ejecuta fuera del servidor y habla con él solo por `/api/worker/*` con su clave propia. La carta debe indicar siempre cuándo un modelo es generado con IA.
