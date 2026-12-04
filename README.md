# linkedin-assistant

Servidor MCP local para gestionar una cuenta propia de LinkedIn con aprobación humana.

Estado: esqueleto. Hay estructura, tipos, esquemas de contrato, documentación y un test de humo. La lógica de cupos, auditoría, aprobación, MCP y API oficial todavía no está implementada.

## Alcance

Fase A:

- Publicar posts con la API oficial de LinkedIn (OAuth de miembro, `w_member_social`).
- Entregar borradores de mensajes, invitaciones y perfil para que el humano los aplique a mano.
- Cola de acciones pendientes, aprobación humana por CLI, cupos y auditoría.

Fase B (no implementada):

- Automatización por navegador. El Acuerdo de Usuario de LinkedIn prohíbe bots para mensajes, contactos e interacciones.

Ver `docs/SPEC.md` y `docs/TAREAS.md`.

## Estructura

- `packages/core`: configuración, cupos, auditoría, acciones y esquemas Zod.
- `packages/adapters`: interfaz de API oficial, adapter fake para tests y navegador desactivado.
- `packages/mcp-server`: contratos de las seis herramientas MCP.
- `scripts/approve.ts`: única vía de aprobación humana.
- `skills/`: guías por área.
- `linkedin-content-draft/` (fuera de este repo): flujo de contenido preservado; no se conecta a LinkedIn.

## Comandos

```bash
corepack pnpm install
corepack pnpm verify
corepack pnpm run approve list
```

`corepack pnpm verify` ejecuta typecheck, lint y tests. No se necesita `pnpm` global.

## Seguridad

- Sin secretos en el repo.
- Sin `confirm` como parámetro de herramienta.
- Sin simular éxitos.
- Sin llamadas a `linkedin.com` en tests.
