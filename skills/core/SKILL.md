---
name: core
description: Use when changing config, quotas, audit, approvals, or action types in packages/core.
---

# Core

## Cuándo usar

Cambios en `packages/core/src`: configuración, cupos, auditoría, acciones pendientes y esquemas.

## Reglas

- Lógica pura y testeable. Sin red y sin `linkedin.com`.
- Fechas y cupos con zona horaria explícita.
- Hash SHA-256 sobre JSON canónico del payload.
- Estados válidos: `pending`, `approved`, `rejected`, `executed`, `expired`.
- Toda transición escribe auditoría.
- Errores explícitos; nunca resultados inventados.

## Flujo

1. Leer `docs/SPEC.md` y `docs/TAREAS.md`.
2. Escribir el test que falla primero.
3. Implementar el mínimo.
4. Ejecutar `corepack pnpm verify`.

## Prohibido

- Aprobar dentro del core.
- Aceptar `confirm` como parámetro.
- Simular una publicación exitosa.
- Guardar secretos.
