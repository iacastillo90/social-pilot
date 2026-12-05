# social-pilot

**Estado**: Fase A completa. Implementado configuración, cupos, auditoría, cola de acciones, CLI de aprobación, servidor MCP con 6 herramientas, y adaptadores Fake/OfficeApi (NotImplemented).

## Qué es

`social-pilot` es un servidor MCP local que gestiona publicaciones en redes sociales con **aprobación humana**. El objetivo es publicar contenido sin violar los Términos de Servicio de cada plataforma, permitiendo al usuario revisar y aprobar cada publicación antes de enviarla.

## Arquitectura

### Principios clave

1. **Aprobación humana**: ninguna herramienta MCP ejecuta acciones directamente. El usuario aprueba mediante una CLI (`scripts/approve.ts`).
2. **Cupo y auditoría**: acciones pendientes tienen cupos (límite de publicaciones por día/hora) y un historial append-only de auditoría.
3. **Adapter por red**: cada red social tiene su propio adapter implementando una interfaz común. Los adapters de navegador están desactivados por los Términos de Servicio.

### Componentes

```
packages/
├── core/          # Configuración, cupos, auditoría, tipos y esquemas Zod
├── adapters/      # Interfaces oficiales por red social
│   └── opencode-local/  # Adaptador local para OpenCode (en desarrollo)
├── mcp-server/    # Contratos de las herramientas MCP
scripts/
├── approve.ts     # CLI de aprobación humana única
skills/            # Guías por área
docs/
├── SPEC.md        # Especificación técnica
├── TAREAS.md      # Roadmap de implementación
├── README.md      # (este archivo)
└── AGENTS.md      # Instrucciones para el agente
```

## Redes sociales soportadas

| Red | Estado | Notas |
|-----|--------|-------|
| LinkedIn (Fase A) | En desarrollo | API oficial con OAuth de miembro, scope `w_member_social` |
| Meta (Instagram, Facebook) | Planificado (A2) | API oficial, requiere cuenta profesional. Límite 50 posts/24h. Hosting temporal de medios necesario. |
| TikTok | Planificado (A2) | API de publicación. En modo privado hasta aprobación. |
| WhatsApp | Opcional (A3) | Solo Cloud API oficial (pago por mensaje). No se permiten librerías no oficiales. |
| Telegram | Planificado (A4) | Bot con Bot API (gratis), long polling. Canales de notificaciones y aprobación. |

## Instalación

```bash
# Requisitos: Node.js 24+, pnpm 12 (usado a través de corepack)
corepack pnpm install

# Verificación
corepack pnpm verify
```

## Uso básico

```bash
# Listar acciones pendientes
corepack pnpm run approve list

# Mostrar detalles de una acción
corepack pnpm run approve show <actionId>

# Aprobar una acción
corepack pnpm run approve approve <actionId>

# Rechazar una acción
corepack pnpm run approve reject <actionId>
```

## API del servidor MCP

| Herramienta | Descripción |
|-------------|-------------|
| `linkedin_get_quota_status` | Consulta cupos de publicación |
| `linkedin_draft_post` | Crea borrador de publicación (no publica) |
| `linkedin_draft_message_reply` | Borrador de respuesta a mensaje |
| `linkedin_draft_profile_update` | Borrador de actualización de perfil |
| `linkedin_list_pending_actions` | Lista acciones pendientes |
| `linkedin_execute_approved` | Ejecuta acción aprobada (publica) |

## Seguridad

- **Sin secretos en el repositorio**: tokens se cargan desde variables de entorno.
- **Sin simulación de éxito**: errores explícitos cuando faltan permisos, OAuth o implementación.
- **Sin automatización por navegador**: los adapters de navegador están desactivados por los Términos de Servicio.
- **Aprobación explícita**: ningún parámetro `confirm` o equivalente.

## Avisos importantes

- **No estás autorizado** a usar este software con cuentas que no sean tuyas.
- **Términos de Servicio**: cada red social puede prohibir ciertos tipos de automatización. El usuario es responsable de cumplir los TOS.
- **Este no es un producto oficial** de LinkedIn, Meta, TikTok, WhatsApp o Telegram.

## Contribuir

Ver [CONTRIBUTING.md](CONTRIBUTING.md).

## Reportar vulnerabilidades

Ver [SECURITY.md](SECURITY.md).

## Licencia

Apache-2.0 — ver [LICENSE](LICENSE).