---
name: mcp-server
description: Use when changing MCP tools, their strict input/output schemas, or the tool registry.
---

# MCP server

## Cuándo usar

Cambios en `packages/mcp-server` o en `packages/core/src/schemas/tools.ts`.

## Reglas

- Seis herramientas, nombres y contratos de `docs/SPEC.md`.
- Esquemas Zod `.strict()`: campos desconocidos se rechazan.
- Ninguna herramienta acepta `confirm` ni equivalente.
- Las herramientas con efecto crean acciones `pending`; no publican.
- `linkedin_execute_approved` exige estado `approved` y TTL vigente.
- Sin red en tests.

## Flujo

1. Actualizar el esquema y el contrato.
2. Test de contrato y de rechazo de campos desconocidos.
3. Implementar el handler.
4. Ejecutar `corepack pnpm verify`.

## Prohibido

- Aprobar o rechazar desde el servidor.
- Ejecutar acciones pendientes sin aprobación.
- Simular éxito.
- Ocultar errores en respuestas exitosas.
