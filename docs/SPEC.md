# social-pilot — SPEC

Estado: fase A completa; fases 1 a 6 del roadmap hechas en código (ver `docs/ROADMAP.md`). Además de LinkedIn, la cola publica en Facebook, Instagram, TikTok, Bluesky y un canal de Telegram, y envía mensajes de WhatsApp, siempre con aprobación humana (sección 5).

## Estado de Tareas (Fase A)

- T1: Configuración, cupos y auditoría (✓ completado)
- T2: Cola de acciones pendientes (✓ completado)
- T3: CLI humana de aprobación (✓ completado)
- T4: Servidor MCP con las seis herramientas (✓ completado)
- T5: Adapter oficial de publicación (✓ completado - OAuth 2.0 con refresh token)
- T6: Verificación y documentación (✓ completado)

## 1. Objetivo y alcance

`social-pilot` es un servidor MCP local para gestionar publicaciones en redes sociales con aprobación humana.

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
3. Solo un humano aprueba. Las vías son la CLI `scripts/approve.ts` y el dashboard web (`packages/api` + `apps/dashboard`), que envía el hash que el humano vio; si no coincide, la decisión se rechaza. El servidor MCP no puede aprobar ni rechazar. Desde el dashboard el humano también puede editar el texto de una acción pendiente (`PUT /api/actions/:id`, con el hash que vio): el hash se recalcula, la acción sigue `pending` y hay que aprobarla con el hash nuevo. El MCP no puede editar. Al aprobar, el humano puede fijar `scheduledFor` (hasta 30 días): la acción queda `approved` y la API la ejecuta a esa hora con el mismo hash; el vencimiento se extiende hasta una hora después de esa hora. `unschedule` quita la hora: la acción sigue aprobada y vuelve a Hoy para publicarla a mano. El MCP no puede programar.
4. `linkedin_execute_approved` solo ejecuta acciones con estado `approved`, dentro del TTL y cuyo payload sigue coincidiendo con el hash aprobado. La acción pasa a `executing` (bloqueo persistente entre procesos), se consume el cupo de su red, se llama a la API oficial de esa red y solo con respuesta exitosa queda `executed` con el id real (URN en LinkedIn). Si la red falla, queda `failed`, se devuelve el cupo y se audita el error. Si no se sabe si salió (se cortó la conexión o la red contestó 5xx), queda `failed` con `uncertain: true` y el cupo cuenta como usado; nada la reintenta.
   - **Aprobar y ejecutar**: el panel, el botón de Telegram y el del dispositivo aprueban y piden ejecutar en la misma decisión (`executeRequestedAt` y `requestedFrom`, guardados con la aprobación). La ejecuta la API (`packages/api/src/executor.ts`; `linkedin_execute_approved` del MCP sigue pudiendo ejecutar algo ya aprobado, con la misma reserva), que mira la cola cada 0,5 s; el servidor de voz deja el pedido y no tiene credenciales. Un pedido que no empezó en 15 minutos, o cuya red no está conectada, se retira: la acción sigue `approved` y se ejecuta a mano. Lo aprobado sin ese pedido (la CLI, o antes de que existiera) nunca sale solo. Los mensajes de WhatsApp quedan afuera (`runsOnApproval`): aprobarlos no los envía.
5. Nunca simular éxito. Si falta OAuth, red, permiso o implementación, se devuelve un error visible; no se inventan URNs, IDs ni resultados.
6. Cupos configurables por acción, con zona horaria explícita y corte antes de consumir. `draft_post` comprueba el cupo sin consumirlo; la ejecución lo consume. Los borradores de mensajes y perfil consumen su cupo al generarse.
7. Auditoría append-only de cada transición: pendiente, aprobada, rechazada, ejecutada, bloqueada por cupo, expirada o error.
8. Sin `pkill`, `killall`, `fuser` ni kills por nombre. Procesos propios se controlan por PID o PGID verificado.
9. Sin secretos en el repositorio ni en logs. Los tokens viven fuera del repo y se cargan por entorno.
10. La fase B permanece desactivada por defecto y su adapter lanza un error explícito.

## 3. Contratos de herramientas MCP

Los esquemas de entrada y salida viven en `packages/core/src/schemas/tools.ts` con Zod. Todos usan `.strict()`, así que un campo desconocido como `confirm` es rechazado. Los contratos se declaran en `packages/mcp-server/src/tools/contracts.ts`; la lógica está implementada en `packages/mcp-server/src/index.ts`.

El servidor MCP se expone por stdio (`dist/main.js`) y por Streamable HTTP en modo stateless (`dist/http-main.js`, `POST /mcp`, sin sesiones). Ambos comparten los mismos stores y reglas; ninguna herramienta aprueba.

| Herramienta | Entrada | Salida | Efecto |
| --- | --- | --- | --- |
| `linkedin_get_quota_status` | `{}` | fecha, zona, límites, usados, restantes | Ninguno; solo lectura |
| `linkedin_get_persona` | `{}` | `brief` (texto), `insights` (tipo, texto, fuentes), `plan` editorial | Ninguno; solo lectura del perfil formal |
| `linkedin_draft_post` | `text` (1–3000), `visibility` (`PUBLIC` o `CONNECTIONS`) | `actionId`, `preview`, `payloadHash`, `expiresAt`, `status: "pending"` | Crea acción pendiente |
| `social_draft_post` | `network` (`linkedin`, `facebook`, `instagram`, `tiktok`, `telegram`, `bluesky`), `text` (1–5000, el servicio aplica el largo de cada red), `visibility` (default `PUBLIC`), `imageMediaId`, `videoMediaId` | lo mismo más `network` | Crea acción pendiente; Instagram exige imagen y TikTok video |
| `whatsapp_draft_message` | `to` (número internacional) y `text` (1–4096) o `template` (`name`, `language`, `params`) | `actionId`, `to` normalizado, `preview`, `payloadHash`, `expiresAt`, `status: "pending"` | Crea acción pendiente de tipo `send_message` |
| `whatsapp_prepare_message` | `text` (1–1500), `to` y `contactName` opcionales | `draftId`, `to` normalizado, `contactName`, `preview`, `status: "ready"`, aviso | Guarda un borrador `whatsapp_link`. No envía ni gasta cupo: el panel (Hoy y el chat) lo abre con `https://wa.me/<número>?text=…` y la persona presiona enviar. Sin número, WhatsApp pregunta a quién |
| `linkedin_draft_message_reply` | `threadId`, `message`, `tone` opcional | `draft`, aviso de aplicación manual | Ninguno; devuelve texto |
| `linkedin_draft_profile_update` | `section`, `proposedText`, `rationale` opcional | `draft`, aviso de aplicación manual | Ninguno; devuelve texto |
| `linkedin_list_pending_actions` | `status` opcional | lista de acciones con id, tipo, red (`conector` en una `connector_call`, que además trae `summary`), estado y fechas | Ninguno; solo lectura |
| `linkedin_execute_approved` | `actionId` | `actionId`, `status: "executed"`, resultado | Publica o envía, en su red, solo si la acción está `approved`. Fuera de la API (stdio o HTTP) no hay almacén de medios: lo que lleva imagen o video falla con un error visible y se ejecuta desde el dashboard |

Herramientas generales (`packages/mcp-server/src/tools/assistant.ts`, sobre `packages/core/src/planner` y
`packages/core/src/web`). Editan datos locales de la propia persona en `<storageDir>/assistant/`, así que no
crean acciones pendientes; las que borran llevan `destructiveHint` y el asistente pide confirmación. Las fechas
se aceptan con zona o sin ella (`2026-12-17T09:00` se entiende en la zona configurada) y las salidas agregan
`local`, la hora legible.

| Herramienta | Entrada | Efecto |
| --- | --- | --- |
| `tasks_list` | `status` (`open`, `done`, `all`), `dueBefore`, `limit` | Lectura |
| `task_create` / `task_update` / `task_delete` | `title`, `notes`, `due`, `priority` / `id` + cambios (`status: done`) / `id` | Escribe; borrar pide confirmación |
| `notes_search` / `note_create` / `note_update` / `note_delete` | `query` / `title`, `body`, `tags` / `id` + cambios / `id` | Búsqueda sin acentos, todas las palabras |
| `reminders_list` / `reminder_create` / `reminder_update` / `reminder_cancel` | `at`, `text`, `repeat` (`none`, `daily`, `weekdays`, `weekly`) | Un recordatorio sin repetir no puede quedar en el pasado |
| `agenda_list` / `event_create` / `event_update` / `event_delete` | `from`/`to` (por defecto, 7 días) / `title`, `start`, `end`, `allDay`, `location`, `notes` | `event_create` devuelve `conflicts` (superposiciones) |
| `memory_list` / `memory_save` / `memory_confirm` / `memory_forget` | — / `text`, `inferred` / `memoryId` / `memoryId` | Hasta 200 recuerdos, cada uno `confirmed` o `inferred` (lo dedujo el asistente); confirmar solo tras el sí de la persona; rechaza claves, tokens y números de tarjeta |
| `memory_block_append` / `memory_block_replace` | `block` (`persona`, `preferencias`, `contexto`), `line` / `text` | Memoria central, hasta 1500 caracteres por bloque, siempre en el prompt; reemplazar pide confirmación |
| `journal_add` / `journal_list` | `text` / `from`, `to` (AAAA-MM-DD; sin fechas, hoy y ayer) | Registro diario por día local; hoy y ayer entran al prompt |
| `memory_search` | `query`, `kinds` (`fact`, `journal`, `note`, `conversation`), `limit` | Busca en recuerdos, notas, registro y conversaciones de chat y voz; devuelve fragmento, fecha, canal y título para citar. Su resultado se trata como no confiable (`openWorldHint: true`) porque una conversación puede repetir algo leído en la web |
| `web_search` | `query`, `limit` | SearXNG (`WEB_SEARCH_URL`) o Brave (`BRAVE_SEARCH_API_KEY`); sin ninguno, error visible |
| `web_read` | `url`, `maxChars` | Solo `http(s)` a hosts públicos (cada IP resuelta y cada redirección se validan), 2 MB, 15 s, solo texto o HTML |

Estados de acción: `pending`, `approved`, `rejected`, `executed`, `expired`.

> **Nota:** `OfficialApiAdapterImpl` usa OAuth 2.0 real con refresh token automático y publica en `POST /rest/posts` de la Posts API versionada, con las cabeceras `X-Restli-Protocol-Version: 2.0.0` y `Linkedin-Version: YYYYMM` (default `202611`, configurable con `LINKEDIN_API_VERSION`). Al recibir 401, refresca el token usando `refresh_token`, `client_id` y `client_secret` y reintenta la publicación una vez. También maneja 429 (rate limit) y 409 (conflicto de escritura) con backoff configurable. Para publicar con imagen usa la Images API (`POST /rest/images?action=initializeUpload`, subida binaria y `content.media.id`), con el mismo token `w_member_social`.

## 3.1 API HTTP del dashboard

`packages/api` expone el mismo flujo de aprobación que el servidor MCP, más los materiales y el
perfil. El servidor de desarrollo escucha en `:8787`; el dashboard (nginx, `:8090`) proxya `/api/`.
Todas las rutas exigen `Authorization: Bearer <token>` (salvo `/api/health` y `/api/ready`). El token sale de
`DASHBOARD_TOKEN` o, si no está, de `<storageDir>/dashboard.token`, que se genera al primer arranque.
`DASHBOARD_AUTH=off` lo desactiva solo fuera de producción. `POST /api/media` exige además la cabecera
`X-Social-Pilot-Client`, para que un formulario de otro sitio no pueda subir archivos.

| Método y ruta | Efecto |
| --- | --- |
| `GET /api/config`, `GET /api/overview`, `GET /api/quota` | Lectura |
| `GET /api/audit` (`?limit=`, 1 a 5000, 500 por defecto) | Últimos eventos de la auditoría, del más nuevo al más viejo |
| `GET /api/health`, `GET /api/ready` | Sin token. `health`: el proceso responde. `ready`: lee la cola y escribe en la carpeta de datos; 503 con `checks` si algo falla |
| `GET /api/actions` (`?status=`, `?network=`), `POST /api/posts`, `PUT /api/actions/:id` | Cola de publicación; `POST /api/posts` acepta `network`, `imageMediaId` y `videoMediaId` |
| `POST /api/messages` (`to`, `text`) | Mensaje de WhatsApp pendiente |
| `GET /api/public-media/:id?exp=&sig=` | Imagen para Instagram, sin token: enlace HMAC-SHA256 de 1 h, solo `post_image` |
| `POST /api/actions/:id/{approve,reject,execute,unschedule}` | Decisiones humanas. `approve` con `execute: true` también ejecuta y responde 200 con la acción como quedó: hay que mirar `status`, `uncertain` y `error`. 400 para WhatsApp |
| `GET /api/drafts`, `POST /api/drafts/:id/{done,undone}` | Borradores de mensaje, perfil y WhatsApp personal |
| `POST /api/media` (multipart `kind` + `file`), `GET /api/media`, `GET|DELETE /api/media/:id` | Materiales |
| `GET|PUT /api/profile`, `PUT /api/profile/desired`, `POST /api/profile/cv/:mediaId` | Perfil |
| `GET|PUT /api/settings`, rutas de credenciales y OAuth | Configuración |

Materiales (`packages/api/src/media.ts`):

- `kind`: `cv`, `profile_photo`, `post_image`, `post_video`. Límite 20 MB (64 MB para `post_video`, el
  tope de TikTok para subir en un bloque) y SHA-256 calculado al guardar.
- Validación por MIME declarado *y* magic bytes (PDF, DOCX/ZIP, JPEG, PNG, WEBP, MP4/MOV, WebM, texto).
- `post_image` acepta solo JPEG o PNG porque la Images API de LinkedIn no publica webp.
- Almacenamiento: disco local (`<storageDir>/media` + `media.json`) por defecto; MinIO si se
  define `MINIO_ENDPOINT` (bucket `MINIO_BUCKET`, default `social-pilot`, creado al primer uso).
  La metadata siempre vive en el volumen compartido, así el bucket se puede recrear.
- Descarga autenticada por `GET /api/media/:id`, con el `Content-Type` original.

Perfil (`packages/core/src/profile`):

- Campos `name`, `headline`, `about`, `location`, `skills`, `links`; cada uno guarda `value`,
  `source` (`manual` | `cv` | `linkedin`) y `updatedAt`. Editar un campo lo marca `manual`.
- `desired` guarda lo que la persona quiere proyectar; `compareProfile` produce sugerencias
  antes/después (titular, about, skills, ubicación) que el humano aplica.
- `POST /api/profile/cv/:mediaId` extrae texto (mammoth para DOCX, unpdf para PDF) y completa
  solo datos vacíos o venidos de un CV; nunca pisa un dato cargado a mano.

Datos y operación:

- La auditoría se guarda en `audit.jsonl`, una línea JSON por evento. Pasados 5 MiB se rota a
  `audit-<fecha UTC>-<n>.jsonl` y se conservan los últimos 10 archivos. Un `audit.json` del formato anterior
  se migra solo en la primera escritura. Una línea cortada por una caída se ignora al leer.
- Cada archivo de datos se escribe en un temporal con `fsync`, se renombra y se hace `fsync` de la carpeta:
  un corte de luz deja la versión vieja o la nueva. Los archivos nuevos se crean con permisos 600.
- Una acción guarda `executingSince` al empezar a publicarse. Si sigue en `executing` 15 minutos después
  (el servidor se cayó a mitad), la API la pasa a `failed` con un aviso y lo deja en la auditoría. No se
  reintenta sola: puede que la red haya publicado, y el humano revisa antes de volver a intentar. Lo que
  ejecutaba la propia API (`executingBy: "api"`) se cierra así apenas vuelve a arrancar, sin esperar.
- Una llamada a un conector que puede escribir sale una sola vez: antes se pide la lista de herramientas, que
  renueva la sesión si venció, y la llamada no se repite aunque falle. Solo las lecturas se repiten.
- Las tareas periódicas (publicaciones programadas, recordatorios y la recuperación anterior) nunca
  arrancan otra vez mientras la anterior sigue corriendo.
- La API, la voz y el MCP por HTTP escriben registros en JSON por línea (`time`, `level`, `service`, `msg`
  y campos). `LOG_LEVEL` elige el mínimo (`debug`, `info`, `warn`, `error`; por defecto `info`).

Errores de la API:

- Toda respuesta lleva `X-Request-Id`. El cuerpo de un error es `{ "error": "<mensaje>" }`.
- 400 datos inválidos (Zod agrega `issues`), 401 token del panel, 404 recurso inexistente, 409 estado
  que no permite la operación (aprobar algo ya ejecutado, hash distinto), 413/415 archivo, 422 CV ilegible,
  429 cupo diario, 502 la red o el adaptador fallaron al publicar.
- Un error no previsto responde 500 `{ "error": "Error interno del servidor", "requestId" }` sin
  detalles internos, y se registra en stderr como una línea JSON con el mismo `requestId`.
- `GET /api/media/:id` responde con `X-Content-Type-Options: nosniff` y `Content-Security-Policy:
  sandbox`, para que un archivo subido no se ejecute como página.

Publicación con imagen:

- El payload aprobado guarda `imageMediaId` (referencia opaca al medio), no los bytes.
- Al ejecutar, `withMediaImages` (`packages/api/src/routes/context.ts`) lee los bytes del almacén y los
  entrega al adapter, que hace `POST /rest/images?action=initializeUpload`, sube el archivo a la
  `uploadUrl` y publica con `content.media.id = urn:li:image:…` y `altText` opcional.
- La Images API no tiene paso de finalize. El URN se puede referenciar de inmediato.
- Un `imageMediaId` desconocido, de otro `kind` o de un tipo no publicable se rechaza al crear o
  editar la acción (400/415), antes de la aprobación.

## 3.2 Perfil formal (Fase 2)

`packages/core/src/persona` guarda en `persona.json` (volumen de datos local): el texto del CV importado, las fuentes públicas que la persona autorizó, los hallazgos (`findings`, cada uno con fuente, URL y fecha), el perfil formal (`insights`: resumen, titulares, experiencia, formación, habilidades, logros, temas, intereses y tono, cada uno con sus fuentes y origen `llm` o `manual`) y el plan editorial.

- La investigación (`packages/api/src/research.ts`) exige `consent: true` y solo consulta APIs públicas sin clave (GitHub REST, dev.to, Wikipedia REST) y las URLs que indica la persona, con su RSS si existe. Bloquea hosts locales y privados, limita tamaño y redirecciones. No consulta LinkedIn ni buscadores.
- La síntesis usa el LLM de Ajustes > Asistente (`packages/api/src/llm.ts`: protocolo OpenAI o Anthropic). Se descartan los datos sin una fuente real (`cv` o el id de un hallazgo). Al regenerar, lo que el humano escribió o corrigió (`origin: "manual"`) se conserva.
- Los borradores del plan editorial pasan por `ActionService.draftPost`: quedan `pending`, auditados y sujetos al cupo; nunca se publican sin aprobación.

### 3.2 MCP por HTTP y WebSocket de voz

- MCP Streamable HTTP (`packages/mcp-server/src/http.ts`, `:8788/mcp`): exige `Authorization: Bearer`
  (`MCP_HTTP_TOKEN` o `<storageDir>/mcp-http.token`); rechaza con 403 un `Host` fuera de la lista
  (`localhost`, `127.0.0.1`, `[::1]`, `mcp-http` y `MCP_HTTP_ALLOWED_HOSTS`) o un `Origin` de navegador no
  listado en `MCP_HTTP_ALLOWED_ORIGINS`. `GET /healthz` responde sin token para el healthcheck.
- WebSocket de voz (`packages/voice-server`, `:8790`): el primer mensaje es `auth` con el token
  (`VOICE_AUTH_TOKEN` o `<storageDir>/voice.token`). Una conexión con `Origin` de navegador fuera de
  `VOICE_ALLOWED_ORIGINS` se rechaza en el handshake. `audio_start` solo acepta `format: "pcm16"` y
  `sampleRate` entre 8000 y 48000; si no, responde `UNSUPPORTED_FORMAT` o `INVALID_SAMPLE_RATE`.
  Un `audio_start` nuevo o el cierre de la conexión cancelan el turno en curso (LLM, herramientas y
  síntesis). Cada conexión es una conversación guardada (canal `voice`) que se ve en el dashboard.
- Límites del WebSocket de voz: un mensaje de más de 256 KiB cierra la conexión (1009); sin `auth` en
  10 s responde `auth_error` y cierra con 4008 `auth_timeout`; un ping cada 30 s corta al cliente que no
  responde; con `VOICE_MAX_SESSIONS` conexiones abiertas (16) el handshake recibe 503; como mucho
  `VOICE_STT_CONCURRENCY` transcripciones de whisper a la vez (2), las demás esperan su turno.
- Transcripción: `whisper-server` queda cargado como proceso hijo en `127.0.0.1`, con un puerto libre y una
  ruta aleatoria, y atiende de a una frase. Si cae, se vuelve a levantar con esperas crecientes; mientras tanto,
  o con `WHISPER_ENGINE=cli`, se usa `whisper-cli`. Si los dos fallan, el turno termina con un error visible.

#### Protocolo de voz v1 (`packages/voice-server/src/protocol.ts`)

El cliente pide v1 con `protocol: 1` en `auth`; sin ese campo el servidor habla el protocolo 0 (el de los
dispositivos ya instalados: `transcription`, `response_text` y luego el audio, sin estados). `auth_ok`
responde con `protocol` y `features` (`vad`, `stream_tts`, `confirm`, `metrics`, `announce`, `approvals`,
`device`, `reminders`).

Tokens: cada dispositivo registrado en **Ajustes > Dispositivos** tiene su propio token (`spd_…`, se muestra
una vez; se guarda solo su SHA-256 en `<storageDir>/assistant/devices.json`, hasta 50 equipos). Con ese
token, el `deviceId` de la sesión es el del registro (el que manda el equipo se ignora), se anota la
última conexión y la versión de firmware, y borrar el dispositivo lo
deja afuera: si estaba conectado, recibe `auth_error` y se cierra en 10 s o menos. El token compartido
(`VOICE_AUTH_TOKEN`) sigue funcionando, pero no puede aprobar acciones de la cola.

| Cliente → servidor | Uso |
|---|---|
| `auth {token, deviceId, firmware?, protocol?, conversationId?, capabilities?, fired?}` | `token` es el del dispositivo o un pase del dashboard. Solo un pase (o la voz sin auth) puede fijar `conversationId` para seguir una conversación del chat. Un equipo declara en `capabilities` lo que sabe hacer (`volume`, `brightness`, `display`, `offline_reminders`, `camera`; lo demás se ignora, y del dashboard solo cuenta `camera`) y en `fired` los recordatorios que sonaron sin conexión (hasta 16 ids, tal como llegaron en `reminders`) |
| `audio_start {sampleRate, format: "pcm16", vad?}` | Con `vad: true` el cliente manda audio continuo y el servidor decide dónde termina cada frase; sin `vad`, la frase va de `audio_start` a `audio_end` |
| binario | PCM16 little-endian mono |
| `audio_end`, `wake_word_detected`, `ping` | Igual que en v0 |
| `confirm {decision: "approve" \| "reject"}` | Respuesta con botón a una acción que pide permiso |
| `cancel` | Corta lo que el asistente esté pensando o diciendo |
| `decide_pending {id, decision, payloadHash}` | Solo con token propio: aprueba o rechaza la acción de la cola que se le avisó con `pending`. El hash tiene que coincidir con lo que se le dijo |
| `device_result {id, ok, result?, error?}` | Respuesta a un `device_command` con el mismo id |

| Servidor → cliente | Uso |
|---|---|
| `state {state}` | `idle`, `listening`, `thinking` o `speaking`, para luces o pantalla |
| `transcription {text, continued?}` | Lo que entendió (vacío si fue solo ruido: no hay respuesta). `continued: true`: el texto ya incluye la frase anterior, que quedó sin responder |
| `conversation {id}` | Conversación guardada de este turno |
| `response_delta {text}`, `response_text {text}` | Respuesta mientras se escribe y texto final |
| `tool {id, name, status}`, `confirmation_required {tool, args}` | Herramientas y acciones que esperan permiso |
| `audio_start {sampleRate, format}`, binario, `audio_end` | Audio de la respuesta, frase por frase: empieza a sonar mientras el modelo sigue escribiendo. `audio_end` dice que no viene más audio; el equipo todavía puede tener algo por reproducir |
| `audio_stop` | Dejar de reproducir ya y descartar lo que quede: la persona habló encima (barge-in). No sale más audio de ese turno; un `audio_start` posterior es audio nuevo |
| `metrics {sttMs, firstTextMs, firstAudioMs, totalMs, sttChunks}` | Latencias del turno, medidas desde el fin del habla; `totalMs` no cuenta la espera a que termine de sonar. También van al log |
| `announce {id, text, reminderId?}` | El asistente habla por su cuenta (un recordatorio que venció, o qué espera aprobación); sigue `state: speaking` y el audio. Solo a dispositivos libres; se corta con `cancel` o hablando encima |
| `pending {count, action: {id, type, summary, payloadHash} \| null}` | Solo con token propio: cuántas acciones esperan y la más vieja. Llega al entrar y cuando cambia (revisa cada 10 s); la primera vez que el equipo está libre, la dice en voz alta |
| `pending_result {id, status}` | La decisión del botón quedó registrada (`approved` o `rejected`). Si se aprobó para ejecutar, llega otra vez con cómo terminó (`executed`, `failed`, `uncertain` o `not_started`) y el equipo lo dice con `announce` |
| `device_command {id, name, args}` | Orden de una herramienta del equipo: `set_volume {level}`, `set_brightness {level}` (0 a 100) o `status {}`. Sin `device_result` en 3 s, la herramienta falla. Con `camera`, y solo si la persona lo pidió hablando: `take_photo {}` (15 s; responde `{photo}`) y `set_face_greeting {on}` |
| `reminders {now, items: [{id, at, text}]}` | Solo a equipos con `offline_reminders`: los próximos recordatorios (48 h, hasta 16; `at` y `now` en segundos desde 1970, texto de 60 caracteres). Llega al entrar y cuando cambia (revisa cada 30 s) y reemplaza la lista anterior; `now` pone en hora el reloj del equipo |

Ritmo del audio (`playback.ts`), igual en v0 y v1: el servidor manda la voz a la velocidad en que suena, con
`VOICE_PLAYBACK_LEAD_MS` (400) de adelanto como máximo más un trozo de hasta 100 ms. El turno sigue en
`speaking` hasta el fin estimado de la reproducción más 200 ms, y hasta entonces hablar encima manda
`audio_stop`. El servidor estima ese fin con su reloj: el equipo no lo confirma.

VAD del servidor (`vad.ts`): Silero VAD a 16 kHz en tramos de 32 ms (`silero.ts`, sin dependencias nativas).
Con `VOICE_VAD=energy`, a otra frecuencia o si el modelo no carga, energía por tramos de 20 ms contra un piso
de ruido adaptativo. Habla tras 60 ms
de voz, pausa a los 350 ms de silencio (ahí se transcribe el trozo dicho, `VOICE_STT_CHUNK_MS`, 2000 por
defecto, 0 lo apaga) y fin de frase a los 750 ms. Guarda 300 ms antes del inicio para no comerse la primera
sílaba. Si la persona sigue hablando antes de que haya respuesta, lo nuevo se suma a lo anterior. Pasados
3 s del fin de la frase, el turno en curso sigue (sin hablar) mientras se transcribe lo nuevo, y si resultó ser solo ruido
responde normalmente.

Aprobación desde el dispositivo (T7 y T8, `approvals.ts`): el servidor de voz lee la cola y aprueba o
rechaza con el mismo `ActionService` que el dashboard, con `by: "<nombre> (dispositivo)"` y el hash que
se le dijo, así que queda en la auditoría y falla si la acción cambió o venció. Nunca crea ni modifica
acciones ni las ejecuta: aprobar deja el pedido y la API la ejecuta. Antes de decidir, la voz dice qué hace el
botón ("aprobarla y publicarla ahora"). Si ese texto exacto (id y hash) no terminó de sonar en esa conexión, el
servidor responde `NOT_HEARD`, no aprueba y lo dice de nuevo; así una acción editada se vuelve a oír. Al terminar, dice el resultado en el equipo donde se aprobó, en cuanto
esté libre (hasta 24 h después). El firmware pide mantener apretado el botón, sin conversación abierta,
después de oír la acción.

Herramientas del equipo (fase 10, `device-tools.ts`): en los turnos de un equipo que declaró capacidades,
el modelo ve además `device_set_volume`, `device_set_brightness` (cada una solo si el equipo la declaró) y
`device_status`. Son locales y no destructivas (la política las deja pasar sin preguntar), existen solo
mientras ese equipo está conectado y nunca tapan una herramienta del servidor MCP con el mismo nombre
(`RespondInput.extraTools` del asistente). El dashboard nunca las tiene.

Recordatorios sin conexión: el equipo guarda la lista de `reminders` en NVS. Si a la hora de uno no está
conectado, suena una campana, se ve una campana en la pantalla y queda anotado; si el equipo estuvo apagado
y el recordatorio venció hace más de 30 minutos, se descarta sin sonar. Conectado, el equipo no hace nada:
lo dice el servidor como siempre. Al volver, manda los anotados en `auth.fired`; antes de abrir la sesión
el servidor marca esos avisos como entregados en el canal `voice` (`planner.notifications.markDelivered`,
así el aviso normal no los repite) y después dice qué eran ("Mientras no tenía conexión sonó un
recordatorio: …"). Sin conexión no hay voz: la campana es todo lo que el equipo puede hacer solo.

Micrófono del dashboard: el navegador pide un pase con `POST /api/voice/session` (`{ticket, expiresAt,
path}`; firma HMAC con el token de voz, válido 5 minutos, `ticket: null` si la voz corre con
`VOICE_AUTH=off`) y abre `wss://<dashboard>/voice`, que nginx (o Vite en desarrollo) pasa al servidor de
voz. Nunca ve el token de los dispositivos.

### 3.3 Núcleo del asistente (`packages/assistant`)

- **Cliente LLM único** (`createLlmClient`): lo usan el perfil, los borradores, la voz y el chat. Lee
  Ajustes > Asistente en cada llamada (un cambio de proveedor aplica sin reiniciar). Habla dos protocolos:
  Anthropic (`/messages`) y compatible con OpenAI (`/chat/completions`: FreeLLMAPI, OpenAI, Gemini,
  OpenRouter y cualquier otro, incluido Ollama en `/v1`). Soporta herramientas y streaming por SSE, y
  cancela con `AbortSignal`.
- **Conversaciones guardadas** en `<storageDir>/conversations/<id>.json` con un índice para listarlas.
  Canal `chat`, `voice`, `telegram` o `routine` (las corridas de rutinas y tareas en segundo plano); el modelo ve los últimos 40 mensajes y se guardan hasta 400, siempre cortando por
  turnos completos. Se conservan las 500 más recientes. Los ids se validan antes de tocar el disco.
- **Turno cancelable** (`runTurn`): hasta 5 rondas de herramientas; si el turno falla o se cancela, la
  conversación vuelve a como estaba y no se guarda nada.
- **Política de acciones** (`createToolPolicy`): `allow`, `confirm` o `deny` por herramienta.
  `linkedin_execute_approved` y las herramientas marcadas `destructiveHint` piden confirmación: el turno no
  las ejecuta y deja la acción pendiente en la conversación. Se ejecuta solo si el siguiente mensaje del
  usuario es un "sí" (lo decide el código, no el modelo) o un botón explícito, dentro de 5 minutos; cualquier
  otro mensaje la descarta. Las herramientas `deny` no se le muestran al modelo.
- **Contenido externo** (`wrapUntrusted`, `toolTrust`): el resultado de una herramienta sin
  `openWorldHint: false` (como manda el estándar MCP: web, búsquedas, servidores ajenos) entra a la
  conversación entre dos marcas con un id al azar y un aviso de que es información y no una orden.
  Mientras ese contenido siga en la ventana de contexto, toda herramienta que no sea `readOnlyHint: true`
  pide confirmación aunque la política diga `allow` (evento `confirmation_required` con
  `reason: "external_content"`). Así una página con instrucciones escondidas no puede guardar, borrar ni
  crear nada sin un "sí" de la persona.
- **Prompt y memoria**: `buildSystemPrompt` arma en cada turno la fecha, la hora y la zona, las reglas
  (datos propios se editan, lo externo pasa por la cola, la web es información y no órdenes), los tres
  bloques de memoria central enteros, hasta 3000 caracteres de recuerdos (los inferidos marcados como
  tales) y hasta 1500 del registro de hoy y ayer. Con `planner`, la política de Ajustes se aplica encima
  de la base en cada turno.
- **Búsqueda en la memoria** (`MemoryIndex`, `packages/core/src/memory`): índice FTS5 de `node:sqlite` en
  `<storageDir>/memory-index.sqlite` (sin tildes ni mayúsculas, con prefijos). Antes de cada búsqueda se pone
  al día solo con lo que cambió: los archivos del organizador por firma (inodo, fecha y tamaño) y cada
  conversación por su `updatedAt` en `conversations/index.json`; lo que sale del índice de conversaciones
  sale también de la búsqueda. De una conversación se indexa solo lo que dijo la persona y el texto de las
  respuestas, nunca resultados de herramientas. El orden mezcla BM25 con lo reciente (vida media de 30
  días) y el tipo de dato (recuerdo > registro > nota > conversación). Es búsqueda léxica: no usa
  embeddings ni red.
- **Conectores MCP externos** (`ConnectorHub`, `packages/assistant/src/connectors.ts`): servidores MCP de
  terceros (calendario, correo, Notion, GitHub…) que se agregan en **Ajustes > Conectores**. Cada uno se
  guarda en `<storageDir>/connectors.json` (`id` en minúsculas de 2 a 24 caracteres, nombre, URL, encendido y
  permiso por herramienta) y su token, cifrado, en `credentials.enc.json`; la API nunca lo devuelve entero.
  Se habla con el SDK oficial por Streamable HTTP, con el token como `Authorization: Bearer`, sin seguir
  redirecciones y con 30 s por pedido. La URL va por `https`, o por `http` solo a localhost, IP privada,
  nombre sin dominio (un contenedor) o `.local`, `.lan`, `.internal`, `.home.arpa`; nunca con usuario y clave
  ni a direcciones link-local o de metadatos. Las herramientas se publican como `<id>__<herramienta>` (las que
  pasan de 64 caracteres se omiten) con la descripción precedida por `[Nombre]`, y siempre con
  `openWorldHint: true`: su resultado entra como contenido no confiable. Permiso por herramienta: `allow`
  (por defecto si el servidor la marca `readOnlyHint`) la llama directo; `approve` (por defecto para el resto)
  no la llama: crea una acción `connector_call` en la cola con `{connector, connectorName, tool, args,
  summary}`, donde `summary` lo arma el código (`Nombre · herramienta` y una línea por argumento, cortada a 300
  caracteres) y el hash cubre los argumentos completos; `deny` la oculta. Al ejecutar lo aprobado el hub
  vuelve a revisar que el conector siga encendido y la herramienta no se haya prohibido. Un servidor caído no
  deja al asistente sin sus herramientas propias. Los servidores que solo hablan por stdio se conectan con un
  puente HTTP en su propio contenedor (ver `docs/DEPLOY.md`); el panel no lanza procesos.
- **Servidor de archivos** (`packages/mcp-server/src/files`, `files-main.ts`): MCP por Streamable HTTP que corre en el
  computador de la persona y se agrega como conector. Lectura (`readOnlyHint`): `files_list`, `files_search`,
  `file_read`, `trash_list`. Con aprobación: `file_create` (nunca pisa), `file_edit` (fragmento exacto y único),
  `file_delete` (a la papelera) y `trash_restore`. Límites y uso en `docs/ARCHIVOS.md`.
- **WhatsApp Web** (`packages/mcp-server/src/whatsapp-web`, `whatsapp-main.ts`, `apps/whatsapp-extension`): MCP por
  Streamable HTTP que corre en el computador de la persona, apagado por defecto. `whatsapp_web_status` dice si hay sesión;
  `whatsapp_web_send` (`to`, `contactName`, `text`) va siempre a la cola, aunque el conector la permita. La extensión
  consulta `POST /extension/{poll,begin,finish}` con la misma contraseña y solo desde un origen de extensión. `begin` da
  permiso una vez por mensaje, justo antes del clic: lo que vence antes no salió y lo que falla después queda incierto
  (`_meta["social-pilot/uncertain"]`). Uso y riesgos en `docs/WHATSAPP_WEB.md`.
- **Herramientas en proceso**: la API usa las mismas herramientas del servidor MCP sin red
  (`createInProcessToolProvider`, cliente y servidor MCP unidos en memoria), con los mismos almacenes. Las
  anotaciones MCP (`readOnlyHint`, `destructiveHint`) alimentan la política.

#### Chat de texto (`packages/api/src/chat.ts`)

| Ruta | Uso |
|---|---|
| `POST /api/chat` | `{ message, conversationId?, confirmation?, photo? }` (`message` hasta 8000 caracteres; `photo` es un JPEG en base64 de hasta 1 MB que se usa en ese turno y no se guarda (ver `docs/CAMARA.md`), y no va junto con `confirmation`; `confirmation` es `approve` o `reject` para la acción que espera permiso). Responde `text/event-stream` |
| `GET /api/conversations?channel=chat\|voice\|telegram\|routine&limit=50` | Lista (más reciente primero; sin `channel`, todas menos las de rutinas) |
| `POST /api/voice/session` | Pase corto para el WebSocket de voz (ver *Protocolo de voz v1*); 501 sin voz configurada |
| `GET /api/conversations/:id`, `DELETE /api/conversations/:id` | Historial para mostrar y borrado |
| `GET /api/assistant/tools` | Herramientas con su decisión efectiva (`decision`) y la recomendada (`defaultDecision`) |
| `GET\|PUT /api/assistant/policy` | `{decisions: {herramienta: allow\|confirm\|deny}}`: lo que la persona cambió en Ajustes; se aplica en el turno siguiente (chat y voz) |
| `GET\|POST /api/connectors`, `PATCH\|DELETE /api/connectors/:id`, `POST /api/connectors/:id/test` | Conectores MCP: listar con estado (`ok`, `error`, `off`), herramientas, permiso efectivo y recomendado y el token enmascarado; crear (`{id, name, url, token?}`); cambiar `name`, `url`, `enabled`, `tools` (`{herramienta: allow\|approve\|deny}`) y `token` (string o `null` para borrarlo); borrar (también su token) y volver a probar. 501 sin almacén de conectores o sin credenciales |
| `GET\|POST /api/devices`, `PATCH\|DELETE /api/devices/:id` | Dispositivos de voz: listar (sin el hash del token), crear (`{name}`, devuelve `{device, token}` una sola vez), renombrar y borrar |

#### Organizador (`packages/api/src/planner-routes.ts`)

| Ruta | Uso |
|---|---|
| `GET\|POST /api/planner/{tasks,notes,reminders,events,memory}` | Listar (`?status=`, `?q=` en notas, `?from=&to=` en agenda) y crear |
| `PATCH\|DELETE /api/planner/<colección>/:id` | Editar y borrar (`{status: "cancelled"}` cancela un recordatorio) |
| `GET /api/planner/today` | Tareas, eventos y recordatorios del día |
| `PATCH /api/planner/memory/:id` | `{text}` edita (y confirma) un recuerdo; `{status: "confirmed"}` solo lo confirma |
| `GET /api/planner/memory-blocks`, `PUT /api/planner/memory-blocks/:id` | Bloques `persona`, `preferencias` y `contexto` (`{text}`, hasta 1500 caracteres) |
| `GET\|POST /api/planner/journal`, `DELETE /api/planner/journal/:id` | Registro diario (`?from=&to=` en AAAA-MM-DD; sin rango, los últimos 7 días) |
| `GET /api/planner/search?q=&kinds=&limit=` | Búsqueda en recuerdos, notas, registro y conversaciones (`kinds` separados por coma) |
| `GET /api/notifications?unseen=1`, `POST /api/notifications/seen` (`{id?}`) | Avisos (`kind`: `reminder`, `system` o `routine`). Uno con `notBefore` en el futuro, dejado en horas de silencio, no se lista ni se reclama hasta esa hora |

El scheduler de la API (cada `SOCIAL_PILOT_SCHEDULER_MS`) dispara los recordatorios vencidos: cada uno deja
un aviso y, si se repite, pasa a la próxima fecha. El dashboard los muestra; el servidor de voz los reclama
(`claim("voice")`, cada `VOICE_ANNOUNCE_MS`, solo si hay un dispositivo libre) y los dice con `announce`.

#### Rutinas y proactividad (`packages/core/src/routines`, `packages/assistant/src/routines.ts`)

Una **rutina** es un pedido al asistente que corre solo a una hora fija y deja el resultado en el panel y en
un aviso. Cada una es un archivo `<storageDir>/assistant/routines/<id>.yaml` (el nombre del archivo es el id):

```yaml
id: resumen-de-la-manana       # minúsculas, números y guiones, 2 a 40
name: Resumen de la mañana
schedule: "0 8 * * 1-5"        # cron de 5 campos en la zona de la persona, o @hourly/@daily/@weekly/@monthly
prompt: Resumime lo que tengo hoy.
enabled: true                  # opcional (true)
allowWrites: false             # opcional (false): sin permiso, solo ve herramientas readOnlyHint
notify: true                   # opcional (true): avisa al terminar
```

Hasta 50 rutinas de 16 000 bytes cada una; el YAML se lee con el esquema `core`, sin claves repetidas ni más
de 10 alias. Un archivo que no valida no corre y aparece en `errors` con su motivo.

- **Motor** (`RoutineEngine`): la API lo llama en cada vuelta del scheduler. Busca la hora que tocaba entre la
  vuelta anterior y ahora (al arrancar, hasta 10 minutos atrás), así un reinicio no repite ni pierde corridas
  recientes; cada corrida se registra con su `slot` y no se corre dos veces. Hasta 2 a la vez y 10 minutos
  cada una; lo que se cortó por un reinicio queda `failed`. Sin LLM configurado no corre nada.
- **Sin nadie que confirme**: la corrida es un turno en el canal `routine` con `unattended`. Lo que pediría
  confirmación (una herramienta `destructiveHint`, o una que no es de solo lectura con contenido externo en
  contexto) falla con un error para el modelo y no queda pendiente. Publicar sigue pasando por la cola de
  aprobación como siempre. Una rutina nunca ve `background_task_start` ni `routine_create`.
- **Tareas en segundo plano**: `background_task_start` (`{title, instructions}`) corre un pedido largo con las
  mismas reglas y avisa al terminar; `background_task_list` muestra las últimas. El registro de corridas
  (`assistant/routine-runs.json`, las últimas 300) guarda rutinas y tareas: `kind` (`routine` o
  `background`), `trigger` (`schedule`, `manual` o `assistant`), `status`, salida (hasta 8000 caracteres) y
  la conversación.
- **Herramientas del asistente**: `routine_list` (solo lectura) y `routine_create` (`destructiveHint`: la
  persona confirma antes de que exista).
- **Revisión periódica**: cada `everyMinutes` revisa tareas vencidas y eventos que empiezan dentro de
  `lookaheadMinutes`, y avisa una vez por tarea por día y por evento. Funciona aunque no haya LLM.
- **Horas de silencio**: un aviso que nace dentro de ellas lleva `notBefore` con la hora en que terminan.
  Por defecto: silencio de 22:00 a 08:00, revisión cada 30 minutos con 60 de anticipación
  (`assistant/proactivity.json`).
- **Voz**: el servidor de voz dice un aviso de rutina como "Título. El resultado completo está en el panel."

| Ruta | Uso |
|---|---|
| `GET /api/routines` | `{routines, errors, template}`; cada rutina trae `yaml`, `nextRunAt`, `lastRun` y `running` |
| `POST /api/routines` | `{yaml}` crea (201); 400 si no valida, si el id ya existe o si ya hay 50 |
| `GET\|PUT\|DELETE /api/routines/:id` | Ver, reemplazar (`{yaml}`, el id no cambia) y borrar |
| `PATCH /api/routines/:id` | `{enabled}` |
| `POST /api/routines/:id/run` | Corre ahora (202 `{run}`); 409 si ya corre, hay 2 corriendo o no hay LLM |
| `GET /api/routines/runs?limit=&routineId=` | Últimas corridas, rutinas y tareas en segundo plano |
| `GET\|PUT /api/proactivity` | `{quietHours: {start, end} \| null, review: {enabled, everyMinutes 15–720, lookaheadMinutes 10–240}}` |

Sin almacén de rutinas las rutas responden 501.

#### Habilidades (`packages/core/src/skills`, `packages/assistant/src/skills.ts`)

Una **habilidad** es una guía en Markdown para un tipo de pedido, con el formato de `SKILL.md` de Agent
Skills y OpenClaw: un encabezado YAML con `name` (minúsculas, números y guiones, 2 a 40) y `description`
(10 a 300 caracteres: el asistente la elige por esa frase), y debajo los pasos (hasta 12 000 caracteres, el
archivo hasta 16 000 bytes). No se aceptan otros campos.

```markdown
---
name: post-linkedin
description: Para escribir, mejorar o acortar una publicación de LinkedIn.
---
1. Leé el perfil con linkedin_get_persona…
```

- **Incluidas**: `post-linkedin`, `resumen-del-dia` y `planificar-semana`, en el código. Se apagan o se
  reemplazan con una propia del mismo nombre; al borrar la propia vuelve la incluida.
- **Propias**: `<storageDir>/assistant/skills/<name>.md`, hasta 40. Un archivo que no valida (o cuyo `name`
  no coincide con el del archivo) no se usa y aparece en `errors`. Las apagadas se guardan en
  `assistant/skills-settings.json` (`{disabled: []}`).
- **En el prompt** entra solo la lista de las encendidas (`- nombre: descripción`, hasta 3000 caracteres),
  con la regla de leer la que encaje antes de responder. El cuerpo se lee con `skill_read` (`{name}`,
  `readOnlyHint`, `openWorldHint: false`): su resultado es de la persona y no se marca como contenido externo.
  Lo usan el chat, Telegram, la voz y las rutinas.
- **Solo el panel las escribe**: no hay herramienta para crear ni cambiar habilidades, así una página o un
  mensaje no pueden dejar instrucciones guardadas. Una habilidad no suma herramientas ni permisos: publicar
  sigue pasando por la cola y lo que pide confirmación la sigue pidiendo.

| Ruta | Uso |
|---|---|
| `GET /api/skills` | `{skills, errors, template}`; cada una trae `name`, `description`, `markdown`, `source` (`builtin` o `custom`), `enabled` y `overridesBuiltin` |
| `POST /api/skills` | `{markdown}` crea una propia (201); 400 si no valida, si ya existe, si es el nombre de una incluida o si ya hay 40 |
| `PUT /api/skills/:name` | `{markdown}` reemplaza una propia o crea la versión propia de una incluida; el nombre no cambia |
| `PATCH /api/skills/:name` | `{enabled}` |
| `DELETE /api/skills/:name` | Borra una propia; 400 para una incluida (se apaga) |

Sin almacén de habilidades las rutas responden 501 y el asistente no ve `skill_read`.

Eventos SSE de `POST /api/chat`, en orden: `conversation` (`{id}`, siempre primero), luego `text`
(`{delta}`), `tool_call`, `tool_result`, `tool_error`, `confirmation_required`, `confirmation_resolved`, y al
final `done` (`{text, conversation}`) o `error` (`{message}`). Hay un comentario de keep-alive cada 15
segundos. Si el navegador corta la conexión, el turno se cancela y no se guarda. Sin LLM configurado la ruta
responde 501. El historial (`GET /api/conversations/:id`) muestra solo mensajes del usuario y del asistente,
con las herramientas usadas en cada respuesta (`status`: `ok`, `error`, `confirmation`, y `actionId` cuando
creó una acción pendiente) y `pendingConfirmation`.

Rutas del dashboard: `GET /api/persona`, `PUT /api/persona/sources`, `POST /api/persona/research`, `POST|DELETE /api/persona/findings[/:id]`, `DELETE /api/persona/cv`, `POST /api/persona/synthesize`, `POST|PUT|DELETE /api/persona/insights[/:id]`, `PUT /api/persona/plan`, `POST /api/persona/drafts` (`count` 1–5, `topic` opcional).


## 4. Capas del asistente

- Capa 1 (hecha): servidor MCP y API con las APIs oficiales para publicar; lo que no se puede publicar por API son borradores que el humano aplica.
- Capa 2 (hecha): backend de voz (`packages/voice-backend` y `packages/voice-server`: whisper.cpp, LLM con las herramientas MCP y Piper) en el perfil `voice` de Docker.
- Capa 3 (hecha, falta probar en hardware): firmware propio en `firmware/esp32` (ESP-IDF 5.3 con ESP-SR) que habla el protocolo de voz v1; se descartaron xiaozhi-esp32 y ESPHome Voice porque usan protocolos propios. Botones Aprobar, Rechazar y Configurar.
- T7 (hecha): aprobación por dispositivo, sobre el WebSocket de voz en lugar de un endpoint HTTP aparte (`decide_pending`). Token por dispositivo, aprueba un id pendiente y nunca crea ni modifica acciones; cada uso queda en auditoría.
- T8 (hecha): el dispositivo recibe las acciones pendientes y el estado (`pending`, `state`). Los cupos no se le mandan porque el equipo no tiene pantalla todavía; se preguntan por voz y el asistente responde con `linkedin_get_quota_status`. Cuando llegue la pantalla se agregan al mensaje `state`.
- Nota de producto: LinkedIn es para adultos (mínimo 16 años). Antes de vender a menores hay que revisar privacidad (micrófono siempre activo) y certificaciones.

Las capas 2 y 3 y las tareas T7 y T8 ya viven en el repo; ver las secciones de voz más arriba y `firmware/esp32/README.md`.

## 5. Otras redes (Fase 6)

Todas siguen el mismo contrato que LinkedIn: borrador → acción `pending` con hash → aprobación humana →
ejecución con cupo y auditoría. Solo APIs oficiales. Las credenciales se guardan cifradas desde
**Ajustes > Conexiones** o se leen del entorno (`.env.example`); sin ellas la red queda "sin conectar" y lo
aprobado espera.

- **Vencimiento de tokens** (`packages/core/src/credentials/expiry.ts`): cada red tiene un campo `tokenExpiresAt`
  de tipo `date` (AAAA-MM-DD o ISO 8601; se rechaza al guardar si no es una fecha real). LinkedIn guarda también
  `refreshTokenExpiresAt` y, con refresh token, cuenta esa fecha. OAuth y cada renovación los completan a partir
  de `expires_in`. `GET /api/settings` devuelve `tokens` (estado `ok`, `expiring` con menos de 7 días o
  `expired`). El trabajo periódico `token-expiry` de la API revisa cada hora y deja una notificación
  `kind: "system"` con clave `token:<red>:<etapa>:<fecha>`, así cada etapa (`soon`, `last-day`, `expired`) avisa
  una sola vez. La voz lee solo la primera frase y remite al panel.

- **Payload**: las publicaciones guardan `network` (salvo LinkedIn, para que sus hashes no cambien) y
  `videoMediaId` si hay video. Los mensajes son acciones `send_message` con `{ network: "whatsapp", to, text }`
  y el número normalizado a 8–15 dígitos.
- **Reglas** (`packages/core/src/service`): texto hasta 3000 (LinkedIn), 5000 (Facebook), 2200 (Instagram
  y TikTok), 4096 (Telegram, 1024 con imagen) o 300 (Bluesky, contados como se ven); Instagram exige imagen; TikTok exige video y no lleva imagen; las demás no llevan video. Un error
  de regla es `PostRuleError` (400 en la API).
- **Cupos**: `publish_post` (LinkedIn), `facebook_post`, `instagram_post`, `tiktok_post`, `telegram_post`, `bluesky_post` y
  `whatsapp_message`, configurables con `SOCIAL_PILOT_QUOTA_*`. El borrador comprueba el cupo y la
  ejecución lo consume; si la red falla, se devuelve.
- **Publicadores** (`packages/adapters/src/networks`):
  - Facebook: Graph API v21.0, `/{page-id}/feed` o `/{page-id}/photos` con los bytes de la imagen.
  - Instagram: contenedor con `image_url` (enlace firmado de la API, requiere `PUBLIC_URL` https), espera a
    `FINISHED` y `media_publish`. Meta limita a 50 publicaciones por día por cuenta.
  - TikTok: Direct Post (`/v2/post/publish/video/init/` y subida en un bloque de hasta 64 MB). Renueva el
    token con el refresh token ante un 401 y guarda el nuevo. Mientras TikTok no audite la app solo puede
    publicar privado: `TIKTOK_PRIVACY=SELF_ONLY`. TikTok procesa el video después de recibirlo: la acción queda
    `executed` con `delivery.state: "processing"` y la API consulta `/v2/post/publish/status/fetch/` cada vez más
    espaciado. `PUBLISH_COMPLETE` la confirma; `FAILED` la deja `failed` con el motivo, un aviso en el panel y la voz, y
    un mensaje en Telegram si se aprobó ahí. No se reintenta ni devuelve el cupo. A las 24 h sin respuesta queda
    `unknown`. Que TikTok quite un video después de publicarlo no se detecta.
  - Bluesky: `com.atproto.server.createSession` con la contraseña de aplicación en cada publicación (no se guarda la
    sesión), `uploadBlob` y `createRecord` de `app.bsky.feed.post`. Marca enlaces y hashtags; las menciones quedan como
    texto. Bluesky sirve la imagen original, así que antes se le quitan EXIF, XMP y comentarios (queda la orientación).
    Una imagen de más de 2 MB se rechaza al crear el borrador en el panel; por MCP, al publicar.
  - Telegram: Bot API `sendMessage` o `sendPhoto` (bytes de la imagen) en un canal, `@nombre` o `-100…`, donde el
    bot sea administrador. Texto plano, sin `parse_mode`. `TELEGRAM_CHANNEL_ID` y el token de Conexiones o
    `TELEGRAM_BOT_TOKEN`; sin canal, el bot no publica. No acepta ids de personas.
  - WhatsApp: Cloud API `/{phone-number-id}/messages`, tipo `text` o `template`. Fuera de la ventana de
    24 h desde el último mensaje de la persona, WhatsApp exige plantillas aprobadas y cobra por conversación.
    El payload puede llevar `template: { name, language, params }`; entonces `text` es la vista previa
    (`Plantilla <nombre> (<idioma>): valor · valor`) que ve quien aprueba, y lo que se envía es la plantilla,
    con `params` como valores de `{{1}}`, `{{2}}`… del cuerpo. El nombre va en minúsculas, números y guiones
    bajos; el idioma como `es` o `es_AR`; cada valor sin saltos de línea. Si el texto libre falla por la
    ventana (código 131047) o la plantilla no existe en ese idioma (códigos 132xxx), el error dice qué hacer.
    No se usa el protocolo de WhatsApp Web. La extensión opcional de abajo maneja la página, y va contra sus términos.
- **Telegram** (`packages/api/src/telegram.ts`): el bot. Publicar en un canal es aparte (arriba). Hace dos cosas con `TELEGRAM_BOT_TOKEN`:
  - **Aprobaciones**: con `TELEGRAM_ALLOWED_CHAT_IDS` y `TELEGRAM_ALLOWED_USER_IDS` (van juntas: una sola es
    un error de configuración) el bot avisa cada acción pendiente en texto plano con botones Aprobar y publicar
    (Aprobar y ejecutar en un conector; Aprobar a secas en WhatsApp, que no se envía) y Rechazar. Una pulsación cuenta solo si viene de un usuario permitido en un chat permitido y si el prefijo
    del hash del botón coincide con la acción actual; entonces decide con el hash completo y queda auditada
    como "<nombre> (Telegram)". Los avisos se cierran cuando la acción se decide en cualquier canal, y el
    resultado llega como mensaje nuevo al chat donde se aprobó. Un aviso de antes, con el botón Aprobar, solo aprueba.
  - **Conversación**: en un chat privado, un usuario de `TELEGRAM_ALLOWED_USER_IDS` o una cuenta emparejada
    habla con el mismo asistente del chat (canal `telegram`, misma memoria, herramientas y política; el
    prompt le pide texto sin markdown). Cada chat tiene su conversación hasta `/nueva`; `/ayuda` explica qué
    hace. Las respuestas van en texto plano, cortadas en mensajes de 4000 caracteres, con "escribiendo…"
    mientras tanto; los turnos de un chat van de a uno y se aceptan hasta 3 en espera. Lo que pide
    confirmación llega con botones Sí y No cuyo dato lleva el prefijo del id de la llamada pendiente: solo
    valen en ese chat, para esa persona y mientras esa confirmación siga pendiente. En grupos el bot no
    conversa. Un error del modelo se registra y al chat solo llega "No pude responder esta vez".
  - **Emparejamiento** (`telegram-access.ts`, idea de OpenClaw): quien escribe en privado sin permiso recibe
    una sola vez un código de 8 caracteres (`ABCD-2345`, sin letras ni números ambiguos) que vence en una
    hora; hay como mucho 20 solicitudes abiertas y 20 cuentas emparejadas. La persona lo aprueba en **Ajustes
    > Telegram**. Emparejar da acceso al chat, no a los botones de aprobación. Guardado en
    `<storageDir>/telegram-access.json` (nombre limpio de caracteres de control y cortado a 60).

  Estado del bot (offset, avisos y conversación de cada chat) en `<storageDir>/telegram-state.json`.

  | Ruta | Uso |
  |---|---|
  | `GET /api/telegram` | `{enabled, approvals, chat, error?, requests, paired}`; cada solicitud trae `display` con el código formateado |
  | `POST /api/telegram/pairing` | `{code}` (con o sin guion, en cualquier caja) empareja la cuenta; 404 si no existe o venció |
  | `DELETE /api/telegram/pairing/:code` | Descarta una solicitud |
  | `DELETE /api/telegram/paired/:userId` | Quita una cuenta: deja de conversar al instante |
