# Instrucciones para agentes (Claude, ChatGPT u otros)

Lee esto antes de tocar el repositorio.

1. El plan maestro es *Gastro IQ — Master Development Plan v2.1*. El estado real está en `docs/PROJECT_STATUS.md`: léelo al empezar y actualízalo al terminar cada bloque.
2. Fase actual: **0 — Laboratorio 3D y AR**. No construyas backend, base de datos ni multiempresa hasta que la Fase 0 y la validación comercial (Fase 1) estén cerradas.
3. Presupuesto de servicios: 0 €. No actives nada que pueda generar cargos.
4. Antes de añadir una herramienta, revisa su licencia y la de sus dependencias. Excluidas para uso comercial: TRELLIS / TRELLIS.2 (dependencias NVIDIA no comerciales) y Hunyuan3D (licencia excluye la UE).
5. Modelos 3D: GLB en metros, +Y arriba, base en y = 0, centrados en planta, < 5 MB. Prepáralos siempre con `tools/prepare-model.mjs` y la medida real.
6. La carta (`apps/carta-lab`) no tiene build: HTML, CSS y JS de módulos. Inserta texto con `textContent`, nunca `innerHTML`.
7. Los alérgenos los aporta el restaurante. Nunca afirmes que un plato es seguro para una persona alérgica.
8. No declares nada terminado sin evidencia. Distingue pruebas automáticas, manuales, físicas y pendientes.
9. Ramas: `main` estable, `feature/*` y `fix/*` para cambios. Commits pequeños y descriptivos. No sobrescribas trabajo ajeno.
