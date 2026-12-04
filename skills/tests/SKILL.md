---
name: tests
description: Use when adding or fixing tests for core, adapters, approvals, or MCP contracts.
---

# Tests

## Cuándo usar

Tests nuevos o rotos en `packages/*/tests`.

## Reglas

- Deterministas: reloj y zona horaria controlados.
- Sin red y sin `linkedin.com`; usar `FakeAdapter`.
- Un test por comportamiento, con nombre que describa el resultado.
- Probar el error, no solo el camino feliz.
- Directorios temporales para persistencia.
- No aprobar ni publicar de verdad.

## Flujo

1. Reproducir el fallo.
2. Escribir el test mínimo.
3. Implementar hasta que pase.
4. Ejecutar `corepack pnpm verify`.

## Prohibido

- Depender de la hora real.
- Depender de servicios externos.
- Ocultar fallos con reintentos.
- Simular éxito para que pase el test.
