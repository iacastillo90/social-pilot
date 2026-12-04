# linkedin-assistant — TAREAS

Backlog de implementación de la fase A. El esqueleto actual solo define estructura, tipos y contratos. Ninguna tarea está implementada todavía.

Comandos base: `corepack pnpm install`, `corepack pnpm verify`. No usar `pnpm` global si no está instalado.

## T1 — Configuración, cupos y auditoría

Depende de: nada.

Alcance:

- `packages/core/src/config`: configuración validada, zona horaria y TTL.
- `packages/core/src/quota`: cupos por acción y fecha local; comprobar antes de consumir.
- `packages/core/src/audit`: registro append-only de transiciones.
- Persistencia local en `~/.linkedin-assistant` (o `storageDir` configurado), sin red.

Criterios de aceptación:

- Tests de cupos: límite alcanzado bloquea sin consumir; cambio de día reinicia; zona horaria explícita.
- Tests de auditoría: orden append-only y campos obligatorios.
- `corepack pnpm verify` pasa.
- No se llama a `linkedin.com` en tests ni en tareas.

## T2 — Cola de acciones pendientes

Depende de: T1.

Alcance:

- Implementar `ApprovalsStore` en `packages/core/src/approvals`.
- Crear acciones `pending` con `id`, `type`, `payload`, `payloadHash` SHA-256, `createdAt`, `expiresAt`.
- Transiciones válidas: `pending → approved | rejected | expired`; `approved → executed`.
- Rechazar doble aprobación, doble ejecución y acciones expiradas.
- Escritura atómica en disco y bloqueo para evitar carreras.

Criterios de aceptación:

- Test: hash estable sobre JSON canónico y distinto si cambia el payload.
- Test: acción expirada no se puede aprobar ni ejecutar.
- Test: aprobar dos veces falla de forma explícita.
- `corepack pnpm verify` pasa.

## T3 — CLI humana de aprobación

Depende de: T2.

Alcance:

- Implementar `scripts/approve.ts` con `list`, `show <id>`, `approve <id>`, `reject <id>`.
- Salida JSON legible y códigos de salida distintos de cero en error.
- Sin red. Sin aprobar por defecto. Sin `confirm` como parámetro de herramienta.
- Registrar en auditoría quién aprueba (usuario del sistema) y cuándo.

Criterios de aceptación:

- Test con directorio temporal: crear, listar, mostrar, aprobar y rechazar.
- Test: id inexistente devuelve error y código distinto de cero.
- Test: no hay llamadas de red.
- `corepack pnpm verify` pasa.

## T4 — Servidor MCP con las seis herramientas

Depende de: T2, T3.

Alcance:

- Crear el servidor MCP con el SDK oficial y registrar las seis herramientas de `docs/SPEC.md`.
- Validar entrada y salida con los esquemas Zod estrictos.
- `linkedin_draft_post` crea una acción pendiente; no publica.
- Las herramientas de borrador de mensaje y perfil devuelven texto y avisan que el humano lo aplica.
- `linkedin_execute_approved` exige estado `approved` y TTL vigente; en otro caso devuelve error.
- Sin efectos de red en tests.

Criterios de aceptación:

- Test de contrato: `confirm` y campos desconocidos son rechazados.
- Test: `linkedin_execute_approved` con acción `pending` falla y no llama al adapter.
- Test: las herramientas de solo lectura no escriben estado.
- `corepack pnpm verify` pasa.

## T5 — Adapter oficial de publicación

Depende de: T1, T4.

Alcance:

- Implementar `OfficialApiAdapter.publishPost` con OAuth de miembro y scope `w_member_social`.
- Cargar token desde entorno o archivo local fuera del repo; nunca loguearlo.
- Llamar a la API oficial solo desde la ejecución de una acción `approved`.
- Mantener `FakeAdapter` para tests y `BrowserAdapter` desactivado.

Criterios de aceptación:

- Test con `FakeAdapter`: una acción aprobada publica una vez y registra auditoría.
- Test: token ausente produce error explícito, sin éxito simulado.
- Test: la fase B lanza `NotImplementedError`.
- `corepack pnpm verify` pasa.

## T6 — Verificación y documentación

Depende de: T1–T5.

Alcance:

- Actualizar `docs/SPEC.md` y `README.md` con el comportamiento implementado.
- Verificar que no haya secretos, `confirm` ni llamadas a `linkedin.com` en tests.
- Ejecutar la verificación completa y registrar el resultado.

Criterios de aceptación:

- `corepack pnpm verify` pasa.
- `git remote -v` sigue vacío.
- Búsqueda de secretos sin hallazgos.
- Todos los tests sin red externa.

## Roadmap — NO INICIAR

No implementar nada de esta sección en esta etapa.

- Capa 1 (este repo, fase A): servidor MCP con API oficial solo para publicar; el resto son borradores que el humano aplica.
- Capa 2 (futuro): backend de voz en el PC con STT tipo Whisper, LLM y TTS tipo Piper o Edge-TTS, conectado a este MCP.
- Capa 3 (futuro): dispositivo ESP32-S3 N16R8 con base en xiaozhi-esp32 o ESPHome Voice, wake word local, botón MUTE físico y botón APROBAR.
- T7 (futuro): canal de aprobación por dispositivo. Endpoint HTTP solo LAN, token por dispositivo, aprueba un id pendiente y nunca crea ni modifica acciones; deja registro en auditoría.
- T8 (futuro): endpoint de eventos de solo lectura para el dispositivo: pendientes, cupos y estado.
- Nota de producto: LinkedIn es para adultos (mínimo 16 años). Antes de vender a menores hay que revisar privacidad (micrófono siempre activo) y certificaciones.
- El contenido de `linkedin-content-draft/` se conserva como futura skill de redacción para la fase A (posts), sin automatizar LinkedIn.
