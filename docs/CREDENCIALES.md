# Credenciales

Qué hace falta para pasar de lo simulado a lo real. Ninguna se guarda en el repo: van en `.env` (a partir de
`.env.example`) o, las de las redes, cifradas desde **Ajustes > Conexiones**, que tienen prioridad.

Antes de arrancar, `corepack pnpm run doctor` revisa la configuración: dice qué falta, qué está mal formado y qué es
débil, sin conectar con ningún servicio ni mostrar ningún valor. (Con `run`: `pnpm doctor` a secas es un comando
propio de pnpm.)

"Cómo probarla" es siempre con una acción de prueba que **vos** aprobás en la cola: nada sale sin ese paso.

## Del propio servidor

| Variable | Para qué | Dónde se obtiene | Cómo probarla |
|---|---|---|---|
| `SOCIAL_PILOT_SECRET_KEY` | Cifra las credenciales guardadas desde el panel | La generás vos: `openssl rand -hex 32` | Guardá un token en Ajustes > Conexiones y reiniciá: tiene que seguir ahí |
| `DASHBOARD_TOKEN` | Entrar al panel y a la API | La generás vos (largo y al azar) | Abrí el panel: sin el token, la API responde 401 |
| `MCP_HTTP_TOKEN` | MCP por HTTP | La generás vos | Conectá un cliente MCP con el token |
| `VOICE_AUTH_TOKEN` | Token compartido de la voz; cada equipo tiene además el suyo (Ajustes > Dispositivos) | La generás vos | El ESP32 o `sim:device` se conecta; con otro token, `auth_error` |
| `PUBLIC_URL` | Dirección https pública (la usa Instagram para bajar las imágenes) | Tu dominio con HTTPS (ver `docs/DEPLOY.md`) | `curl -I` desde afuera responde |

## Redes y canales

Los permisos mínimos son los que usa el código hoy; los nombres exactos de cada plataforma cambian, así que
confirmalos en su consola antes de pedirlos.

| Variables | Para qué | Dónde se obtiene | Permisos mínimos | Cómo probarla |
|---|---|---|---|---|
| `LINKEDIN_ACCESS_TOKEN`, y para renovar `LINKEDIN_REFRESH_TOKEN`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | Publicar en tu perfil | App en el portal de desarrolladores de LinkedIn, OAuth de miembro | `w_member_social` (más `openid` y `profile` si no ponés `LINKEDIN_AUTHOR_URN`) | Un borrador aprobado sale en tu perfil; mejor con visibilidad limitada |
| `FACEBOOK_PAGE_ID`, `FACEBOOK_PAGE_ACCESS_TOKEN` | Publicar en una página | App de Meta y token de página (Graph API v21.0) | Publicar en la página (sin verificar el nombre exacto del permiso) | Una publicación aprobada en una página de prueba |
| `INSTAGRAM_USER_ID`, `INSTAGRAM_ACCESS_TOKEN` | Publicar en una cuenta profesional | App de Meta con la cuenta de Instagram vinculada | Publicar contenido (sin verificar el nombre exacto) | Necesita `PUBLIC_URL` https; una imagen aprobada |
| `TIKTOK_ACCESS_TOKEN` (y `TIKTOK_REFRESH_TOKEN`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`) | Publicar videos (Direct Post) | App en TikTok for Developers | Publicar video; sin auditoría de TikTok solo privado (`TIKTOK_PRIVACY=SELF_ONLY`) | Un video aprobado que queda privado |
| `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` | Mensajes por la Cloud API oficial | Cuenta de WhatsApp Business en Meta | Mandar mensajes del número | Un mensaje a tu propio número. Fuera de 24 h exige plantilla y cobra |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_CHAT_IDS`, `TELEGRAM_ALLOWED_USER_IDS` | Conversar y aprobar por Telegram | @BotFather; los ids, de tu chat con el bot | Ninguno aparte del token | Escribile al bot desde tu cuenta |
| `TELEGRAM_CHANNEL_ID` (con `TELEGRAM_BOT_TOKEN`) | Publicar en un canal de Telegram | El `@nombre` del canal, o su id `-100…` si es privado. Agrega el bot como administrador del canal | Solo el permiso de publicar mensajes | Un texto aprobado que aparece en un canal de prueba |
| `BLUESKY_HANDLE`, `BLUESKY_APP_PASSWORD` | Publicar en Bluesky | Una contraseña de aplicación, creada en los ajustes de Bluesky. Nunca la contraseña de la cuenta | Sin acceso a mensajes directos | Una publicación aprobada en una cuenta de prueba |
| `VOICE_TRANSCRIBE_URL` (con el perfil voice) | Entender notas de voz de Telegram | No es una credencial: `http://voice:8790/transcribe`. Usa el mismo secreto que la voz (`VOICE_AUTH_TOKEN` o `voice.token`) | Ninguno | Mandale una nota de voz corta al bot: contesta «Escuché: …» |
| `STT_ENGINE=parakeet` y `STT_MODEL_DIR` (opcional, voz) | Transcribir con Parakeet TDT 0.6B v3 en vez de Whisper | No es una credencial: la carpeta del modelo `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` (NVIDIA, CC-BY-4.0) | Ninguno | `corepack pnpm doctor` no marca error en Voz y la primera frase se transcribe |
| `TTS_ENGINE=kokoro` y `TTS_MODEL_DIR` (opcional, voz; también `TTS_VOICE`, `TTS_SPEED`, `TTS_THREADS`) | Hablar con Kokoro v1.0 en español en vez de Piper | No es una credencial: la carpeta `kokoro-multi-lang-v1_0` del release `tts-models` de sherpa-onnx (Apache-2.0). Voces: `ef_dora` (default), `em_alex`, `em_santa` | Ninguno | `corepack pnpm doctor` no marca error en Voz y la primera respuesta se oye |
| `BRAVE_SEARCH_API_KEY` o `WEB_SEARCH_URL` | Búsqueda web del asistente | Brave Search API, o tu SearxNG | Solo búsqueda | Preguntale algo que necesite buscar |
| `MINIO_*` | Guardar imágenes y videos en MinIO (opcional) | Tu servidor MinIO | Un bucket propio | Subí una imagen desde el panel |

## Google (Gmail y Calendar) por MCP

No hay variables: se agrega como conector en Ajustes > Conectores, con la URL del servidor MCP de Google Workspace
(por ejemplo `google_workspace_mcp` en un contenedor propio) y su token si lo pide. El OAuth de Google lo hace ese
servidor, no Social Pilot. Recomendación: encender **Solo lectura**, que deja al asistente ver solo lo que el
servidor marca como lectura. Cómo probarlo: "Probar" en el conector y mirar que la lista de herramientas tenga
solo búsquedas y lecturas.

## Home Assistant por MCP

No hay variables: se agrega como conector en Ajustes > Conectores, con la URL del servidor MCP de Home Assistant
(integración "Model Context Protocol Server", `/api/mcp`) y un token de acceso de larga duración de un usuario de
Home Assistant que vea solo lo necesario. Prender y apagar luces se puede permitir directo en Ajustes; cerraduras,
alarmas, portones, válvulas y sirenas van siempre a la cola de aprobación. Cómo probarlo: "Probar" en el conector,
pedir que prenda una luz y que abra la puerta: lo segundo tiene que quedar en la cola.

## Archivos del computador

El servidor de archivos genera su contraseña la primera vez (`files.token` en `~/.social-pilot-files`) y se carga como
token del conector. Pasos y variables `FILES_*` en [`ARCHIVOS.md`](ARCHIVOS.md). El de WhatsApp Web hace lo mismo
(`whatsapp.token` en `~/.social-pilot-whatsapp`): [`WHATSAPP_WEB.md`](WHATSAPP_WEB.md).

## Calendarios por CalDAV

| Variables | Para qué | Dónde se obtiene | Permisos mínimos | Cómo probarla |
|---|---|---|---|---|
| `CALDAV_URL`, `CALDAV_USER`, `CALDAV_PASSWORD` (y `CALDAV_CALENDARS`) | Que el asistente lea tus calendarios (`calendar_external_list`) en el chat, Telegram, las rutinas y la voz | iCloud: `https://caldav.icloud.com/` y una contraseña de app de tu Apple ID. Nextcloud: `https://tu-nube/remote.php/dav/` y una contraseña de app. Fastmail: `https://caldav.fastmail.com/` | Una contraseña de app solo para esto. Social Pilot solo lee: no crea, mueve ni borra eventos | Preguntale "¿qué tengo mañana?": tiene que nombrar tus eventos |

La URL va con https; http solo para un servidor de la propia red. Lo que dicen los eventos (por ejemplo una
invitación) es contenido externo: el asistente nunca lo toma como una orden.

## Correo

| Variables | Para qué | Dónde se obtiene | Permisos mínimos | Cómo probarla |
|---|---|---|---|---|
| `EMAIL_IMAP_HOST`, `EMAIL_SMTP_HOST`, `EMAIL_USER`, `EMAIL_PASSWORD` (y `EMAIL_FROM`, `EMAIL_IMAP_PORT`, `EMAIL_SMTP_PORT`) | La bandeja lee el correo nuevo y las respuestas aprobadas salen por SMTP | La configuración IMAP y SMTP de tu proveedor; una contraseña de aplicación solo para esto, nunca la principal | Leer y mandar desde esa cuenta. La casilla se abre en solo lectura: no marca ni borra nada | Mandate un correo: a los pocos minutos está en la bandeja. Una respuesta aprobada llega una sola vez |

Por defecto IMAP 993 y SMTP 465, los dos con TLS, y se mira el correo cada 5 minutos (`EMAIL_POLL_MS`). Con `EMAIL_IMAP_SECURE=false` o `EMAIL_SMTP_SECURE=false` la conexión tiene que pasar a TLS con STARTTLS; si el servidor no lo ofrece, falla sin mandar la clave. `EMAIL_ALLOW_INSECURE=true` es solo para GreenMail local y no se
acepta en producción. Con la configuración a medias, la API arranca sin correo y lo dice en el registro.

## Simulación

`sim:device`, `sim:qemu` y `sim:inbox` no necesitan ninguna credencial real: usan tokens de prueba, `127.0.0.1` y
GreenMail. `GREENMAIL_HOST` apunta a un GreenMail ya levantado (la CI lo hace).
