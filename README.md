# social-pilot

**Estado**: Fases 1 a 6 del [roadmap](docs/ROADMAP.md) implementadas. Publicación en LinkedIn, Facebook, Instagram, TikTok, Bluesky y un canal de Telegram, y mensajes de WhatsApp, con servidor MCP (stdio y HTTP), API HTTP, dashboard web y Docker, con cupos, auditoría, cola de aprobación humana (dashboard, CLI, botón del dispositivo o Telegram) y adapters oficiales. Asistente general (chat de texto, Telegram y voz) con organizador de tareas, recordatorios, agenda, notas y memoria, y búsqueda web. La voz corre en Docker (perfil `voice`: WebSocket, whisper.cpp, LLM con herramientas MCP y Piper). El firmware del ESP32-S3 vive en [`firmware/esp32`](firmware/esp32/README.md) (cara en pantalla OLED opcional, volumen y brillo por voz, recordatorios sin red): compila en CI y falta probarlo en el equipo.

## Qué es

`social-pilot` es un servidor MCP local que gestiona publicaciones en redes sociales con **aprobación humana**. El objetivo es publicar contenido sin violar los Términos de Servicio de cada plataforma, permitiendo al usuario revisar y aprobar cada publicación antes de enviarla.

## Arquitectura

### Principios clave

1. **Aprobación humana**: ninguna herramienta MCP aprueba acciones. El usuario aprueba desde el dashboard web o la CLI (`scripts/approve.ts`), y la aprobación queda atada al hash del contenido que vio.
2. **Cupo y auditoría**: acciones pendientes tienen cupos (límite de publicaciones por día/hora) y un historial append-only de auditoría.
3. **Adapter por red**: cada red social tiene su propio adapter implementando una interfaz común. Los adapters de navegador están desactivados por los Términos de Servicio.

### Componentes

```
packages/
├── core/          # Configuración, cupos, auditoría, cola, borradores y ActionService (reglas del flujo)
├── adapters/      # Publicadores por API oficial (LinkedIn, Facebook, Instagram, TikTok, Telegram, Bluesky, WhatsApp) y FakeAdapter para tests
├── mcp-server/    # Servidor MCP por stdio y por Streamable HTTP (dist/main.js, dist/http-main.js)
├── api/           # API HTTP del dashboard (node:http, sin framework); cada área en src/routes
├── assistant/     # Núcleo del asistente: cliente LLM único (OpenAI y Anthropic, herramientas, streaming), conversaciones guardadas y política de acciones
├── voice-backend/ # STT (whisper.cpp) y TTS (Piper) alrededor del núcleo del asistente
├── voice-server/  # WebSocket de voz para el ESP32-S3 y el dashboard (protocolo v1, VAD, TTS por frase)
apps/
├── dashboard/     # Dashboard web (React + Vite, diseño de mac-talento360-demo, tema claro/oscuro), servido por nginx en Docker
firmware/
├── esp32/         # Firmware del asistente físico (ESP-IDF 5.3, ESP-SR, protocolo de voz v1)
sim/               # Equipo simulado para probar la voz sin la placa
scripts/
├── approve.ts     # CLI de aprobación humana
docs/
├── ROADMAP.md     # Fases 1 a 6
├── SPEC.md        # Especificación técnica
├── PRUEBA_HARDWARE.md # Qué comprobar con la placa en la mano
└── TAREAS.md      # Backlog de la fase A
```

## Inicio rápido con Docker

```bash
cp .env.example .env        # opcional: token de LinkedIn, cupos, zona horaria
docker compose up --build   # backend + dashboard
# abrir http://localhost:8090 y pegar el token del dashboard, que se genera en el primer arranque:
docker compose exec backend cat /data/dashboard.token

# Datos de ejemplo para ver el dashboard con contenido (no llama a LinkedIn):
docker compose exec backend node packages/api/dist/seed-demo.js

# Servidor MCP por stdio para el agente, sobre los mismos datos:
docker compose run --rm -T mcp

# Servidor MCP por Streamable HTTP (sin `docker compose run`):
docker compose --profile mcp up mcp-http
# endpoint: http://localhost:8788/mcp

# Asistente local con FreeLLMAPI en Docker (perfil `llm`):
cp .env.freellmapi.example .env.freellmapi   # completá ENCRYPTION_KEY (openssl rand -hex 32)
docker compose --profile llm up -d freellmapi
# En Ajustes > Asistente: proveedor FreeLLMAPI y la API key unificada `freellmapi-…`
# que muestra el dashboard de FreeLLMAPI en http://localhost:3001.

# Asistente de voz (WebSocket + whisper.cpp + LLM/MCP):
cp .env.freellmapi.example .env.freellmapi   # completá ENCRYPTION_KEY
docker compose --profile voice up --build -d voice
# endpoint: ws://localhost:8790; token del dispositivo: docker compose exec voice cat /data/voice.token

# Opcional: guardar CVs y fotos en MinIO en vez del volumen (MINIO_ENDPOINT=minio en .env):
docker compose --profile minio up --build -d
```

El perfil `voice` levanta `mcp-http` y `freellmapi` junto con el servidor de voz. La imagen incluye
`whisper.cpp` (como servidor local, con el modelo `ggml-base` ya cargado) para transcribir el PCM del dispositivo sin depender del
micrófono del host, y `Piper` con la voz `es_AR-daniela-high` para devolver la respuesta como audio
frase por frase mientras el modelo escribe. Con el protocolo v1 el servidor detecta cuándo terminaste de
hablar (VAD), transcribe por trozos y corta el audio si hablas encima (barge-in); cada turno deja sus
latencias en el log. El botón de micrófono de **Asistente** habla con el mismo servidor a través de nginx
(`/voice`) con un pase de 5 minutos; el navegador nunca ve el token del dispositivo. Si preferís otro proveedor de LLM, configuralo en **Ajustes > Asistente**:
el servidor de voz lee la misma configuración cifrada.

Sin `LINKEDIN_ACCESS_TOKEN` todo funciona salvo publicar: el dashboard lo indica y la ejecución devuelve un
error visible.

### Acceso y tokens

Todo lo que escucha en un puerto exige token por defecto. Si no definís el token por entorno, el servicio
genera uno al primer arranque y lo guarda en el volumen de datos (`/data`, permisos 600):

| Servicio | Variable | Archivo generado | Para desactivar (solo desarrollo) |
| --- | --- | --- | --- |
| API y dashboard | `DASHBOARD_TOKEN` | `dashboard.token` | `DASHBOARD_AUTH=off` |
| MCP por HTTP (`:8788/mcp`) | `MCP_HTTP_TOKEN` | `mcp-http.token` | `MCP_HTTP_AUTH=off` |
| WebSocket de voz (`:8790`) | `VOICE_AUTH_TOKEN` | `voice.token` | `VOICE_AUTH=off` |

Con `NODE_ENV=production` no se puede desactivar ninguno. Además, el MCP por HTTP rechaza un `Host` o un
`Origin` que no estén permitidos (`MCP_HTTP_ALLOWED_HOSTS`, `MCP_HTTP_ALLOWED_ORIGINS`), el WebSocket de voz
rechaza navegadores de un `Origin` no listado en `VOICE_ALLOWED_ORIGINS`, nginx solo responde a los nombres de
`DASHBOARD_HOSTNAMES` y las subidas multipart exigen la cabecera `X-Social-Pilot-Client`. Los tokens se
comparan en tiempo constante y nunca se escriben en los logs.

Para conectar un cliente MCP (por ejemplo OpenCode) al contenedor:

```json
{ "command": "docker", "args": ["compose", "-f", "/ruta/a/social-pilot/docker-compose.yml", "run", "--rm", "-T", "mcp"] }
```

O por HTTP (Streamable HTTP, stateless), apuntando el cliente a `http://localhost:8788/mcp`.

**Producción** (servidor propio con dominio, HTTPS, el ESP32 por `wss://` y respaldos): ver [docs/DEPLOY.md](docs/DEPLOY.md).

## Credenciales desde el dashboard

En **Ajustes** puedes cargar:

- **Asistente** (modelo de lenguaje): proveedor (FreeLLMAPI local, OpenAI, Anthropic, Gemini, OpenRouter u otro compatible con OpenAI), URL base, modelo y API key, con un botón para probar la conexión. FreeLLMAPI pide su API key unificada (`freellmapi-…`, se copia de su propio dashboard). La misma configuración la usan el dashboard y el backend de voz. Con FreeLLMAPI y el modelo `auto`, el chat y la voz piden `auto:fast` (los modelos más rápidos primero); si esa versión lo rechaza, siguen con `auto`. Cada respuesta deja en el registro una línea `llm timing` con cuánto tardó y qué modelo contestó (`docker compose logs backend voice | grep "llm timing"`).
- **LinkedIn** (pestaña Conexiones): Client ID y Client Secret de tu app en **Configuración avanzada**, y el botón **Conectar LinkedIn** (OAuth). Registra en tu app la URL de redirección que muestra la vista (`<PUBLIC_URL>/api/oauth/linkedin/callback`). El token obtenido se usa para publicar y, si se renueva, se guarda solo, junto con la fecha en que vence.
- **Facebook, Instagram, WhatsApp, TikTok, Telegram (canal) y Bluesky** (desplegable **Otras redes**): los campos de sus APIs oficiales, más un campo opcional **Vence el token** (Telegram y Bluesky no vencen).
- **Vencimiento de tokens**: con una fecha guardada (LinkedIn y TikTok la completan solos al renovar), la API revisa cada hora y deja un aviso en el panel y en la voz 7 días antes, el último día y al vencer. La vista de Conexiones marca la red y dice cómo renovarla.

## Cómo se usa el dashboard

- **Asistente**: chat con el asistente. La respuesta aparece mientras se escribe y se ve qué herramientas usa. Puede revisar cupos, leer tu perfil y preparar borradores; cada borrador aparece en el chat con **Aprobar y publicar** y **Rechazar**, que usan la misma cola que Hoy. Pedirle al asistente que publique algo ya aprobado pide tu permiso con un botón (o respondiendo "sí"). Las conversaciones se guardan y se pueden borrar. Necesita el LLM de **Ajustes > Asistente**.
- **Cámara**: en el Asistente, saca una foto con el botón (o di "mira esto, ¿qué es?" con el micrófono encendido) y pregunta por ella; necesita un modelo que acepte imágenes y la foto no se guarda. En **Ajustes > Cámara** puedes registrar tu cara para que te salude por tu nombre: viene apagado, y las caras se reconocen y se guardan solo en tu navegador. Ver [`docs/CAMARA.md`](docs/CAMARA.md).
- **Organizador**: tareas, recordatorios, agenda, notas y la memoria del asistente (memoria central, recuerdos confirmados o inferidos, registro diario y un buscador sobre todo eso y las conversaciones). Es lo mismo que el asistente maneja cuando le decís "recordame…", "anotá…" o "¿qué tengo mañana?", y se edita a mano. Cuando vence un recordatorio aparece un aviso (y una notificación del navegador si la pestaña está en segundo plano) y el dispositivo de voz lo dice en voz alta. El dispositivo guarda los de las próximas 48 horas y los hace sonar aunque se corte la red.
- **Rutinas** (Organizador > Rutinas): pedidos que el asistente corre solo a una hora fija, como "de lunes a viernes a las 8, resumime el día". Cada una es un YAML con un cron; se crea ahí con una plantilla o pidiéndosela al asistente. Corren sin nadie que confirme, así que por defecto solo leen y nunca publican; el resultado queda en la pestaña y en un aviso. Ahí también se ven las tareas en segundo plano y se eligen las horas de silencio (por defecto de 22:00 a 08:00) y la revisión periódica de tareas vencidas y eventos cercanos.
- **Hoy**: una sola bandeja con lo que espera tu decisión. Las publicaciones se ven como en LinkedIn y se pueden **editar** antes de aprobar (el texto editado recibe un hash nuevo y queda pendiente). Con LinkedIn conectado, **Aprobar y publicar** hace las dos cosas. Al crear una publicación podés adjuntar una imagen ya subida en **Perfil** (JPEG o PNG); se sube a la Images API de LinkedIn y se referencia en el post. Rechazar pide un motivo opcional. Toda decisión espera 5 segundos con **Deshacer** antes de enviarse. Las respuestas a mensajes y los cambios de perfil se copian, se aplican a mano en LinkedIn y se marcan como hechos.
- **Calendario**: los próximos 7 días, las publicaciones **programadas** (con *Cancelar programación* y, con LinkedIn conectado, *Publicar ahora*) y el historial de lo publicado, rechazado, vencido o con error, con enlace a LinkedIn.
- **Programar**: desde Hoy, una publicación se aprueba para una fecha y hora (sugerencias de hoy 18:00, mañana 9:00 y lunes 9:00, o cualquier hora entre 5 minutos y 30 días). Aprobar sigue siendo la decisión humana; a esa hora la API la publica sola si LinkedIn está conectado. Si no lo está, la publicación espera hasta una hora después y luego vence.
- **Contexto**: las respuestas muestran el mensaje recibido y a quién van (`receivedMessage`, `contactName`), y los cambios de perfil comparan el texto actual con el propuesto (`currentText`). LinkedIn no deja leer el perfil por API, así que esos campos los entrega el agente o la persona.
- **Perfil**: subí tu CV (PDF/DOCX/texto), fotos de perfil e imágenes para posts. El CV se extrae a un perfil con fuente y fecha por dato, que podés corregir. Compará tu perfil actual contra el que querés proyectar y aplicá las sugerencias (titular, about, habilidades) que elijas. Los materiales se guardan en disco o en MinIO (`MINIO_ENDPOINT` en `.env`).
- **Primeros pasos**: una guía de cuatro pasos (nombre, LinkedIn, asistente, primera decisión) que se oculta sola al completarse o con *Ocultar*.
- **Conectores**: en **Ajustes > Conectores** se suman servidores MCP externos (calendario, correo, Notion, GitHub…) con su URL y un token opcional, que se guarda cifrado. Cada herramienta tiene su permiso: *La usa sola* (lo recomendado para lo que solo lee), *Pasa por tu aprobación* (lo recomendado para lo que crea, envía o borra: aparece en **Hoy** con cada dato completo y **Aprobar y ejecutar**) o *No la usa*. Lo mismo vale en el chat y en la voz.
- **Archivos del computador**: un servidor que corre en tu equipo (`corepack pnpm start:files <carpeta>`) y se agrega como conector. El asistente busca y lee en las carpetas que elijas; crear, editar y borrar espera tu aprobación, y lo borrado va a una papelera. Guía para Windows y Linux en [`docs/ARCHIVOS.md`](docs/ARCHIVOS.md).
- **WhatsApp personal**: el asistente deja el mensaje listo y un botón lo abre en tu WhatsApp. Opcional y contra las reglas de WhatsApp: enviarlo desde tu sesión abierta de WhatsApp Web, con tu sí en cada mensaje. Riesgos y guía en [`docs/WHATSAPP_WEB.md`](docs/WHATSAPP_WEB.md).
- **Habilidades** (Ajustes > Habilidades): guías en Markdown que el asistente lee cuando un pedido encaja, como "cómo escribir un post de LinkedIn" o "cómo armar el resumen del día". Vienen tres incluidas que se apagan o se copian y editan; las propias se crean con una plantilla (un encabezado con `name` y `description`, y los pasos). Las usa el chat, Telegram, la voz y las rutinas. El asistente solo las lee: no puede crearlas ni cambiarlas, y no le dan permisos nuevos.
- **Telegram**: con `TELEGRAM_BOT_TOKEN` el bot conversa con el mismo asistente en un chat privado. Quien le escribe por primera vez recibe un código (`ABCD-2345`, vence en una hora) que aprobás en **Ajustes > Telegram**; ahí también ves y quitás las cuentas emparejadas. Lo que pide confirmación llega con botones Sí y No, y `/nueva` empieza otra conversación. Cada acción pendiente llega con **Aprobar y publicar** (o **Aprobar y ejecutar**), que la hace en el momento y contesta en el mismo chat si salió, si falló y por qué, o si quedó en duda; un mensaje de WhatsApp solo se aprueba. Esos botones siguen siendo solo para `TELEGRAM_ALLOWED_USER_IDS` en `TELEGRAM_ALLOWED_CHAT_IDS`.
- **Ajustes**: Conexiones, Asistente (LLM y permisos de cada herramienta: sin preguntar, pedir confirmación o no usar), Habilidades, Conectores, General (tu nombre y el tema), Actividad (auditoría) y Límites (cupos).

API usada por estas vistas, además de las existentes: `PUT /api/actions/:id` (editar una acción pendiente, con el hash que viste), `reason` opcional en `POST /api/actions/:id/reject`, y `POST /api/drafts/:id/done` o `/undone`. La auditoría registra `actor` (quién decidió), `reason` y el resultado `edited`. Para programar: `scheduledFor` opcional (ISO 8601 con zona) en `POST /api/actions/:id/approve`, y `POST /api/actions/:id/unschedule` para quitarle la hora a una programada (sigue aprobada y vuelve a Hoy). `GET /api/config` agrega `assistantConfigured`. La API revisa las programadas cada 30 segundos; cámbialo con `SOCIAL_PILOT_SCHEDULER_MS`.

Las credenciales se guardan cifradas (AES-256-GCM) en `credentials.enc.json` dentro del volumen y la API solo las devuelve enmascaradas. La clave es `SOCIAL_PILOT_SECRET_KEY` si la defines en `.env` (recomendado) o, si no, una clave aleatoria en `secret.key` del mismo volumen. Lo guardado en el dashboard tiene prioridad sobre las variables de entorno.

## Desarrollo sin Docker

```bash
corepack pnpm install
corepack pnpm dev:api     # API en http://127.0.0.1:8787
corepack pnpm dev:web     # dashboard en http://localhost:5173 (proxy de /api)
corepack pnpm start:mcp   # servidor MCP por stdio
corepack pnpm start:mcp:http   # servidor MCP por Streamable HTTP en http://127.0.0.1:8788/mcp
```

## Redes sociales soportadas

| Red | Estado | Notas |
|-----|--------|-------|
| LinkedIn (Fase A) | ✅ API oficial completa | API oficial con OAuth 2.0 de miembro, scope `w_member_social`, refresh token automático |
| Facebook | ✅ Graph API | Página de Facebook, texto o texto con imagen. Credenciales en Ajustes > Conexiones o `FACEBOOK_*`. |
| Instagram | ✅ Graph API | Cuenta profesional, imagen obligatoria. Meta descarga la imagen de un enlace firmado de 1 h: requiere `PUBLIC_URL` https. |
| TikTok | ✅ Content Posting API | Video hasta 64 MB. Sin auditoría de TikTok solo publica privado (`TIKTOK_PRIVACY=SELF_ONLY`). |
| WhatsApp | ✅ Cloud API oficial | Mensajes de texto o con plantilla aprobada, siempre con aprobación. Fuera de 24 h exige plantilla (en Hoy, **Usar una plantilla aprobada**) y cobra por conversación. El adapter de Evolution API (Baileys, no oficial) queda **experimental** y no se usa. |
| Bluesky | ✅ Protocolo AT | Texto de hasta 300 caracteres, solo o con una imagen de hasta 2 MB. Gratis y sin revisión de app: usuario y contraseña de aplicación en Ajustes > Conexiones, o `BLUESKY_*`. Quita la ubicación de las fotos; las menciones salen como texto. |
| Telegram | ✅ Bot API | Publica texto (4096 caracteres) o foto con texto (1024) en un canal donde tu bot sea administrador: canal y token en Ajustes > Conexiones, o `TELEGRAM_CHANNEL_ID`. Además conversás con el asistente en privado (cuentas nuevas entran con un código que aprobás en el panel) y, con usuarios y chats permitidos, aprobás o rechazás lo pendiente con botones. |

Las redes nuevas se probaron con APIs simuladas; la primera prueba real necesita credenciales propias (ver `docs/SPEC.md`, sección 5).

## Autenticación LinkedIn

Para usar el adapter oficial de LinkedIn, configure las siguientes variables de entorno:

| Variable | Requerida | Descripción |
|----------|-----------|-------------|
| `LINKEDIN_ACCESS_TOKEN` / `ACCESS_TOKEN` | Sí | OAuth 2.0 access token con scope `w_member_social` |
| `LINKEDIN_REFRESH_TOKEN` / `REFRESH_TOKEN` | No (recomendado) | Refresh token para renovación automática en 401 |
| `LINKEDIN_CLIENT_ID` / `CLIENT_ID` | No (requerido si hay refresh token) | Client ID de la app LinkedIn |
| `LINKEDIN_CLIENT_SECRET` / `CLIENT_SECRET` | No (requerido si hay refresh token) | Client Secret de la app LinkedIn |
| `LINKEDIN_AUTHOR_URN` | No | URN del autor. Si falta, se obtiene de `/v2/userinfo` (scopes `openid` y `profile`); si tampoco se puede, publicar falla con un error claro |
| `LINKEDIN_API_VERSION` | No | Versión de la API de Marketing en `YYYYMM` enviada en `Linkedin-Version`. Default: `202611`; cada versión se soporta al menos un año |

El adapter publica en `POST https://api.linkedin.com/rest/posts` (Posts API versionada). Refresca el token automáticamente al recibir 401 y reintenta la publicación una vez. También reintenta 429 (rate limit) y 409 (conflicto de escritura) con backoff configurable.

## Instalación

```bash
# Requisitos: Node.js 24+, pnpm 12 (usado a través de corepack)
corepack pnpm install

# Verificación: tipos, lint con tipos y pruebas
corepack pnpm verify
# Pruebas con cobertura (la CI exige el piso de vitest.config.ts)
corepack pnpm test:coverage

# Prueba de punta a punta: API y MCP como procesos reales, sin credenciales ni redes
corepack pnpm build && corepack pnpm e2e

# El ESP32 simulado contra el servidor de voz (necesita make y gcc o clang; en Mac, las Command Line Tools)
corepack pnpm sim:device
# El firmware compilado dentro de QEMU (necesita Docker en Linux x86_64)
corepack pnpm sim:qemu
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
| `linkedin_get_persona` | Lee el perfil formal y el plan editorial (solo lectura) |
| `linkedin_draft_post` | Crea borrador de publicación (no publica) |
| `social_draft_post` | Borrador para LinkedIn, Facebook, Instagram, TikTok, Bluesky o un canal de Telegram (no publica) |
| `whatsapp_draft_message` | Borrador de mensaje de WhatsApp (no envía) |
| `whatsapp_prepare_message` | Deja listo un mensaje para tu WhatsApp personal: un botón abre el chat y tú lo envías |
| `linkedin_draft_message_reply` | Borrador de respuesta a mensaje |
| `linkedin_draft_profile_update` | Borrador de actualización de perfil |
| `linkedin_list_pending_actions` | Lista acciones pendientes con su red |
| `linkedin_execute_approved` | Ejecuta acción aprobada (publica o envía en su red) |
| `tasks_list`, `task_create`, `task_update`, `task_delete` | Tareas de la persona |
| `notes_search`, `note_create`, `note_update`, `note_delete` | Notas |
| `reminders_list`, `reminder_create`, `reminder_update`, `reminder_cancel` | Recordatorios |
| `agenda_list`, `event_create`, `event_update`, `event_delete` | Agenda local (avisa superposiciones) |
| `memory_list`, `memory_save`, `memory_confirm`, `memory_forget` | Recuerdos confirmados o inferidos (rechaza lo que parezca un secreto) |
| `memory_block_append`, `memory_block_replace` | Memoria central siempre presente: quién sos, cómo te gustan las cosas y en qué andás |
| `journal_add`, `journal_list` | Registro diario de lo que se decide o se hace |
| `memory_search` | Busca en recuerdos, notas, registro y conversaciones de chat y voz, con fecha y canal para citar |
| `web_search`, `web_read` | Búsqueda (SearXNG o Brave) y lectura segura de páginas públicas |
| `routine_list`, `routine_create` | Rutinas del asistente (crear pide confirmación) |
| `background_task_start`, `background_task_list` | Pedidos largos que corren aparte y avisan al terminar |
| `skill_read` | Lee una habilidad de Ajustes > Habilidades (solo lectura) |

Las herramientas del organizador editan datos de la propia persona, así que no pasan por la cola; borrar pide confirmación. Lo que publica o envía a otras personas sigue creando una acción pendiente.

Además, cada conector de **Ajustes > Conectores** suma sus herramientas como `<conector>__<herramienta>` (por ejemplo `cal__create_event`). Las que escriben crean una acción `connector_call` en la cola en vez de ejecutarse.

## Seguridad

- **Sin secretos en el repositorio**: tokens se cargan desde variables de entorno o se generan en el volumen de datos.
- **Autenticación por defecto**: API, MCP por HTTP y WebSocket de voz exigen token (ver *Acceso y tokens*).
- **Sin simulación de éxito**: errores explícitos cuando faltan permisos, OAuth o implementación.
- **Sin automatización por navegador**: no hay adapters de navegador, por los Términos de Servicio de cada red.
- **Aprobación explícita**: ningún parámetro `confirm` o equivalente.
- **Conectores con permiso por herramienta**: lo que un conector escribe espera tu aprobación con los argumentos exactos (el hash los cubre); su token se guarda cifrado y nunca se devuelve entero. Un servidor podría marcar como "solo lectura" algo que no lo es: revisá la tabla de permisos al agregarlo.
- **Contenido externo marcado**: lo que llega de la web u otro servidor MCP entra como no confiable y, mientras el modelo lo tenga a la vista, cualquier cambio pide un "sí" (defensa contra instrucciones escondidas en páginas).
- **Límite de peticiones**: nginx corta con 429 a quien se pase de peticiones o conexiones por IP.

## Avisos importantes

- **No estás autorizado** a usar este software con cuentas que no sean tuyas.
- **Términos de Servicio**: cada red social puede prohibir ciertos tipos de automatización. El usuario es responsable de cumplir los TOS.
- **Este no es un producto oficial** de LinkedIn, Meta, TikTok, WhatsApp, Telegram o Bluesky.

## Contribuir

Ver [CONTRIBUTING.md](CONTRIBUTING.md).

## Reportar vulnerabilidades

Ver [SECURITY.md](SECURITY.md).

## Licencia

Apache-2.0 — ver [LICENSE](LICENSE).