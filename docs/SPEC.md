# linkedin-assistant — SPEC

Estado: esqueleto. Este documento define el alcance y los contratos; no describe una implementación terminada.

## 1. Objetivo y alcance

`linkedin-assistant` es un servidor MCP local para gestionar una sola cuenta propia de LinkedIn con aprobación humana.

Fase A (en alcance):

- Redactar publicaciones y publicarlas mediante la API oficial de LinkedIn con OAuth de miembro y el scope `w_member_social`.
- Redactar respuestas a mensajes, invitaciones y cambios de perfil. El humano copia y aplica esos borradores a mano.
- Mantener cupos, auditoría y una cola de acciones pendientes con aprobación explícita.

Fase B (fuera de alcance):

- Automatización por navegador con Playwright u otra herramienta.
- Enviar mensajes, agregar contactos o interactuar por medios no oficiales.
- El Acuerdo de Usuario de LinkedIn prohíbe los bots para enviar mensajes, agregar contactos o interactuar. El adapter de navegador queda desactivado y no se implementa.

Referencias: [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), [MCP server concepts](https://modelcontextprotocol.io/docs/learn/server-concepts).

## 2. Principios de diseño

1. La aprobación es humana y real, no un parámetro. Ninguna herramienta MCP recibe `confirm=true` ni equivalente.
2. Toda herramienta que produce un efecto crea una acción pendiente con: `id`, `type`, `payload`, hash SHA-256 del payload, `expiresAt`, `status: "pending"`.
3. Solo un humano aprueba. La única vía es `scripts/approve.ts`; el servidor MCP no puede aprobar, rechazar ni ejecutar por sí mismo.
4. `linkedin_execute_approved` solo ejecuta acciones con estado `approved` y dentro del TTL. Cualquier otro estado es un error explícito.
5. Nunca simular éxito. Si falta OAuth, red, permiso o implementación, se devuelve un error visible; no se inventan URNs, IDs ni resultados.
6. Cupos configurables por acción, con zona horaria explícita y corte antes de consumir.
7. Auditoría append-only de cada transición: pendiente, aprobada, rechazada, ejecutada, bloqueada por cupo, expirada o error.
8. Sin `pkill`, `killall`, `fuser` ni kills por nombre. Procesos propios se controlan por PID o PGID verificado.
9. Sin secretos en el repositorio ni en logs. Los tokens viven fuera del repo y se cargan por entorno.
10. La fase B permanece desactivada por defecto y su adapter lanza un error explícito.

## 3. Contratos de herramientas MCP

Los esquemas de entrada y salida viven en `packages/core/src/schemas/tools.ts` con Zod. Todos usan `.strict()`, así que un campo desconocido como `confirm` es rechazado. Los contratos se declaran en `packages/mcp-server/src/tools/contracts.ts`; la lógica no está implementada.

| Herramienta | Entrada | Salida | Efecto |
| --- | --- | --- | --- |
| `linkedin_get_quota_status` | `{}` | fecha, zona, límites, usados, restantes | Ninguno; solo lectura |
| `linkedin_draft_post` | `text` (1–3000), `visibility` (`PUBLIC` o `CONNECTIONS`) | `actionId`, `preview`, `payloadHash`, `expiresAt`, `status: "pending"` | Crea acción pendiente |
| `linkedin_draft_message_reply` | `threadId`, `message`, `tone` opcional | `draft`, aviso de aplicación manual | Ninguno; devuelve texto |
| `linkedin_draft_profile_update` | `section`, `proposedText`, `rationale` opcional | `draft`, aviso de aplicación manual | Ninguno; devuelve texto |
| `linkedin_list_pending_actions` | `status` opcional | lista de acciones con id, tipo, estado y fechas | Ninguno; solo lectura |
| `linkedin_execute_approved` | `actionId` | `actionId`, `status: "executed"`, resultado | Publica solo si la acción está `approved` |

Estados de acción: `pending`, `approved`, `rejected`, `executed`, `expired`.

## 4. Visión y roadmap (NO INICIAR en esta etapa)

- Capa 1 (este repo, fase A): servidor MCP con API oficial solo para publicar; el resto son borradores que el humano aplica.
- Capa 2 (futuro): backend de voz en el PC (STT tipo Whisper, LLM, TTS tipo Piper o Edge-TTS) que conversa con este MCP.
- Capa 3 (futuro): dispositivo ESP32-S3 N16R8, con base en xiaozhi-esp32 o ESPHome Voice, wake word local, botón MUTE físico y botón APROBAR.
- T7 (futuro): canal de aprobación por dispositivo. Endpoint HTTP solo LAN, token por dispositivo, aprueba un id pendiente y nunca crea ni modifica acciones; cada uso queda en auditoría.
- T8 (futuro): endpoint de eventos de solo lectura para el dispositivo: pendientes, cupos y estado.
- Nota de producto: LinkedIn es para adultos (mínimo 16 años). Antes de vender a menores hay que revisar privacidad (micrófono siempre activo) y certificaciones.

Ninguna capa, tarea T7/T8 ni integración de voz se implementa en este esqueleto.
