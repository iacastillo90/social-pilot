# social-pilot — TAREAS

Backlog de implementación de la fase A. Fase A completa: T1–T5 implementadas y T6 completada.

Los adapters de Meta (A2), TikTok (A3) y WhatsApp/Evolution (A4) existen como código con tests unitarios,
pero todavía no están conectados a la cola ni a los cupos. El detalle está en cada sección.

Comandos base: `corepack pnpm install`, `corepack pnpm verify`. No usar `pnpm` global si no está instalado.

## T1 — Configuración, cupos y auditoría

Depende de: nada.

Alcance:

- `packages/core/src/config`: configuración validada, zona horaria y TTL.
- `packages/core/src/quota`: cupos por acción y fecha local; comprobar antes de consumir.
- `packages/core/src/audit`: registro append-only de transiciones.
- Persistencia local en `~/.social-pilot` (o `storageDir` configurado), sin red.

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
- Mantener `FakeAdapter` para tests. No hay automatización de navegador: solo APIs oficiales.
- Implementar refresh token automático en 401 y backoff en 429.

Criterios de aceptación:

- Test con `FakeAdapter`: una acción aprobada publica una vez y registra auditoría.
- Test: token ausente produce error explícito, sin éxito simulado.
- Test: la fase B lanza `NotImplementedError`.
- Test: refresh token automático en 401 y retry.
- Test: backoff en 429 con reintento.
- `corepack pnpm verify` pasa.

✅ HECHO (commit 1c8fcd2)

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

✅ HECHO

## T9 — Materiales y perfil (Fase 2)

✅ HECHO

- Almacén de medios (`packages/api/src/media.ts`): `FileMediaStore` y `MinioMediaStore`,
  validación de MIME + magic bytes, límite de 20 MB, SHA-256, silo `post_image` solo JPEG/PNG.
- Extracción de CV (`packages/api/src/cv.ts`): mammoth (DOCX), unpdf (PDF) y texto plano.
- Perfil actual y deseado (`packages/core/src/profile`): cada dato con fuente y fecha,
  corrección manual, importación de CV y sugerencias antes/después.
- Endpoints HTTP del dashboard: `/api/media`, `/api/profile`, `/api/profile/desired`,
  `/api/profile/cv/:id`.
- Vista `Perfil` en el dashboard (carga de materiales, edición, sugerencias).
- Publicación con imagen: `POST /rest/images?action=initializeUpload` + PUT + `content.media`
  en la Posts API; el payload aprobado guarda `imageMediaId` y la API resuelve los bytes.

Resto de la Fase 2 (perfil formal en `packages/core/src/persona`, detalle en `docs/SPEC.md` §3.2):

- [x] Experiencia, temas, intereses y tono como hallazgos del perfil formal, cada uno con sus fuentes.
- [x] Investigación de fuentes públicas con consentimiento (`packages/api/src/research.ts`: GitHub, dev.to,
  Wikipedia y las URLs que indica la persona).
- [x] Plan editorial: temas, frecuencia, tono y audiencia; `POST /api/persona/drafts` propone borradores que
  entran a la cola.
- [x] Botón para borrar cada dato del perfil.

## Roadmap — fases posteriores

Todas las fases del roadmap están hechas en código (ver `docs/ROADMAP.md`). Lo que queda necesita cuentas
reales o el equipo físico: probar cada red con credenciales propias y probar el firmware en el ESP32-S3.

### Fase A

- T1: Configuración, cupos y auditoría (✓ completado - incluye FileQuotaStore implementado)
- T2: Cola de acciones pendientes (✓ completado)
- T3: CLI humana de aprobación (✓ completado)
- T4: Servidor MCP con las seis herramientas (✓ completado)
- T5: Adapter oficial de publicación (✓ completado - OAuth 2.0 con refresh token)
- T6: Verificación y documentación (✓ completado)

### Capas del asistente

- Capa 1 (hecha): servidor MCP y API con las APIs oficiales para publicar; borradores aplicados por humano.
- Capa 2 (hecha): backend de voz con whisper.cpp, LLM con herramientas MCP y Piper (`packages/voice-*`).
- Capa 3 (hecha en código, falta probar en el equipo): ESP32-S3 N16R8 con wake word local y botones
  Aprobar y Rechazar (`firmware/esp32`).

### A2 — Meta (Instagram y Facebook) — hecho en código, probado con APIs simuladas

Publicadores en `packages/adapters/src/networks` (`facebook.ts`, `instagram.ts`) conectados a la cola, la
aprobación humana y los cupos por red (`facebook_post`, `instagram_post`).

- T7.1: ✓ reglas por red (Instagram exige imagen; límites de texto por red).
- T7.2: ✓ enlace firmado corto (`/api/public-media/:id`, HMAC, 1 hora) para que Instagram descargue la imagen; necesita `PUBLIC_URL` https.
- T7.3: ✓ cupo diario configurable por red (`SOCIAL_PILOT_QUOTA_*`).
- T7.4: ✓ errores de la API visibles en la acción fallida, sin filtrar el token; el cupo se libera.
- Pendiente fuera del código: cuenta profesional de Instagram, app de Meta y prueba con cuentas reales.

### A3 — TikTok — hecho en código, probado con APIs simuladas

Publicador en `packages/adapters/src/networks/tiktok.ts` (Content Posting API, `SELF_ONLY`), con renovación
del token al recibir 401.

- T7.5: pendiente fuera del código: credenciales de desarrollador.
- T7.6: ✓ subida de video (mp4, mov, webm hasta 64 MB) y texto.
- T7.7: ✓ cupo `tiktok_post`.
- T7.8: ✓ SELF_ONLY documentado como comportamiento esperado hasta pasar la auditoría.

### A4 — WhatsApp — Cloud API oficial hecha en código, probada con APIs simuladas

Envío por la Cloud API oficial en `packages/adapters/src/networks/whatsapp.ts`, con borrador, aprobación
humana y cupo `whatsapp_message`. El adaptador Evolution (WhatsApp Web, contra los términos de
WhatsApp) se retiró en la fase 3 de limpieza.

- T7.9: pendiente fuera del código: costo por conversación según la tarifa de Meta del país.
- T7.10: ✓ envío de mensaje de texto (ventana de 24 h; fuera de ella Meta exige plantillas).
- T7.11: ✓ cupo diario configurable.
- T7.12: ✓ advertencia de costos y ventana de 24 h en la documentación.
- T7.13: ✓ WhatsApp personal con el enlace oficial `wa.me`: el asistente deja el texto listo y la persona lo envía.
- T7.14: ✓ envío desde la sesión abierta de WhatsApp Web (`docs/WHATSAPP_WEB.md`), probado con una página imitada; falta probarlo con WhatsApp real.
- Límite: Cloud API oficial, enlace `wa.me` o la extensión opcional de T7.14, que va contra los términos de WhatsApp y
  puede costar el número. Prohibido uso de whatsapp-web.js, Baileys, etc.

### A5 — Aprobaciones por Telegram — hecho en código, probado con API simulada

`packages/api/src/telegram.ts` avisa de cada acción pendiente y permite aprobar o rechazar con botones, solo
desde los usuarios y chats permitidos, comprobando el hash y que no haya vencido.
