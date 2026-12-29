# Roadmap de social-pilot

Visión: un asistente personal que te ayuda a mantener tu presencia en redes sociales a partir de tu propia
información, que conversa contigo por texto o voz, y que nunca publica nada sin tu aprobación. Empieza en
LinkedIn, se extiende a otras redes y termina viviendo también en un dispositivo físico con cara propia.

Reglas que valen para todas las fases:

- Solo APIs oficiales de cada red. Nada de scraping ni automatización por navegador (ver `docs/SPEC.md`).
- El humano aprueba cada acción con efecto. Ninguna herramienta del agente aprueba por su cuenta.
- Cupos diarios, auditoría append-only y verificación de hash antes de ejecutar.
- Sin secretos en el repo. Todo dato personal vive en el almacenamiento local del usuario.

## Fase 1: Docker y dashboard sobre LinkedIn (completada)

Objetivo: levantar todo con `docker compose up` y operar el flujo desde el navegador.

- Corregir los huecos que impedían usar el servidor: entrypoint, dependencias entre paquetes, cupos en
  borrador y ejecución, orden de ejecución (llamar a LinkedIn antes de marcar `executed`), hash canónico
  verificado al aprobar y al ejecutar, bloqueo persistente entre procesos, URN del autor real y handlers
  sin duplicar.
- API HTTP (`packages/api`) sobre las mismas reglas que el servidor MCP (`ActionService` en `core`).
- Dashboard web (`apps/dashboard`): resumen, cola de aprobaciones (aprobar, rechazar y publicar),
  historial de publicaciones, conversaciones, cambios de perfil, auditoría y cupos.
- `docker-compose.yml` con backend, web y servidor MCP por stdio que comparten un volumen de datos.
- Servidor MCP por Streamable HTTP (`packages/mcp-server/src/http.ts`) para conectar el agente al
  contenedor sin `docker compose run`.
- Adapter oficial publicando en la Posts API versionada: `POST /rest/posts` con `Linkedin-Version`
  (`YYYYMM`, default `202611`, configurable con `LINKEDIN_API_VERSION`).

## Fase 2: perfil a partir del CV e información pública

Implementado en el dashboard (Perfil: perfil formal, fuentes públicas, plan editorial, datos y materiales), en
`packages/core/src/persona`, `packages/api/src/{research,llm,persona}.ts` y la herramienta MCP de solo lectura
`linkedin_get_persona`. Detalle en `docs/SPEC.md` §3.1.

Estado: **hecha** (ver `docs/TAREAS.md` → T9). Carga y extracción de CV, perfil por dato con fuente y
fecha (con botón para borrar cada dato), sugerencias antes/después, materiales en MinIO o disco, perfil
formal con experiencia, temas, intereses y tono, investigación pública con consentimiento y plan editorial
que propone borradores a la cola de aprobación.

Objetivo: que el asistente conozca a la persona y escriba con su voz.

- Carga del CV (PDF o DOCX) desde el dashboard y extracción a un perfil estructurado: experiencia,
  habilidades, temas, tono.
- Investigación de información pública y gratuita sobre la persona, siempre con su consentimiento y
  sobre sí misma: sitio personal, GitHub, charlas, artículos, menciones en prensa. Fuentes por API o
  búsqueda web; LinkedIn solo con lo que permite la API oficial (OpenID `userinfo`) y lo que el usuario
  pegue a mano.
- Cada dato del perfil guarda su fuente y la fecha, y el usuario puede corregirlo o borrarlo.
- Plan editorial: temas, frecuencia y borradores sugeridos que entran a la misma cola de aprobación.
- Las sugerencias de perfil (titular, extracto, experiencia) siguen siendo borradores que el humano
  aplica, porque la API de LinkedIn no permite editar el perfil.

## Fase 3: chat interno con texto y voz

Estado: **hecha**. Chat de texto y micrófono del dashboard sobre el mismo núcleo; voz del dispositivo
con protocolo v1 (VAD en el servidor, transcripción por trozos, voz frase por frase y métricas de
latencia). El perfil `voice` ejecuta `packages/voice-server` (WebSocket con token, control de
`Origin`, solo PCM16) y `packages/voice-backend` (whisper.cpp, LLM con herramientas MCP, Piper). La voz y el
chat comparten el núcleo `packages/assistant`: un solo cliente LLM, conversaciones guardadas y la misma
política de acciones. El chat (vista **Asistente**) responde en streaming por SSE, muestra las herramientas
que usa, y los borradores que crea se aprueban o rechazan ahí mismo contra la cola real. Publicar pide un
botón explícito o un "sí". El micrófono del dashboard (botón en **Asistente**) usa el mismo WebSocket con
un pase de 5 minutos. La capa de voz anterior del navegador se retiró en la fase 3 de limpieza; queda en el historial de git.

Objetivo: hablar con el asistente desde el dashboard.

- Panel de chat en el dashboard con historial guardado (hecho).
- Botón de micrófono: voz a texto, respuesta en streaming y texto a voz, con interrupción (barge-in) (hecho).
- El chat puede pedir borradores, pero las acciones con efecto siguen pasando por la cola de aprobación,
  que se puede resolver desde el mismo chat con un botón explícito.

## Fase 4: herramientas generales del asistente

Estado: **hecha**. El asistente deja de ser solo de redes: organiza el día de la persona.

- Organizador local (`packages/core/src/planner`): tareas, notas, recordatorios (una vez, diario, días
  hábiles o semanal), agenda con aviso de superposición y memoria de largo plazo. Vive en
  `<storageDir>/assistant/` y lo comparten la API, el MCP y la voz.
- Herramientas MCP para todo lo anterior, más `web_search` (SearXNG propio o Brave) y `web_read`
  (lectura segura: solo hosts públicos, redirecciones validadas, tamaño y tiempo acotados).
- Prompt general con fecha, hora y zona, y la memoria que la persona pidió guardar.
- Memoria 2.0: tres bloques fijos siempre en contexto (persona, preferencias y contexto), recuerdos
  confirmados o inferidos (lo inferido no se da por cierto hasta que la persona lo confirma), registro
  diario y `memory_search` sobre recuerdos, notas, registro y conversaciones de chat y voz con SQLite FTS5,
  para citar fecha y canal. Ideas de Letta (bloques), Mem0 (hechos inferidos) y OpenClaw (registro).
- Recordatorios: el scheduler de la API los dispara; el dashboard avisa en pantalla (y con notificación
  del navegador) y el dispositivo de voz los dice en voz alta (`announce`).
- Vista **Organizador** en el dashboard y tabla de permisos por herramienta en **Ajustes > Asistente**.
- Calendario externo (Google, Outlook) queda para después: la agenda local cubre el caso y no exige OAuth.

## Conectores MCP externos

Estado: **hecha**. El asistente suma las herramientas de servidores MCP de terceros (Gmail, Calendar,
Notion, GitHub o cualquier otro que hable Streamable HTTP), con ideas de Goose (extensiones con permiso por
herramienta) y de Muse (lo que escribe en tu nombre lo apruebas tú).

- **Ajustes > Conectores**: URL, token cifrado, encender o apagar, probar y un permiso por herramienta
  (*La usa sola*, *Pasa por tu aprobación*, *No la usa*). Lo que solo lee se usa directo por defecto.
- Lo que escribe crea una acción `connector_call` en la misma cola de siempre: aparece en **Hoy** con cada
  argumento completo, en Telegram y en el dispositivo, y se ejecuta al aprobarla (o a la hora programada).
- Todo resultado de un conector entra como contenido no confiable.
- Un servidor que solo habla por stdio se conecta con un puente HTTP en su propio contenedor.

## Fase 5: asistente físico con ESP32-S3

Estado: **hecha en código, falta probarla en el equipo**. El firmware vive en `firmware/esp32`
(ESP-IDF 5.3, se compila en CI) se prueba simulado (`sim:device`, `sim:qemu`)
y [PRUEBA_HARDWARE.md](PRUEBA_HARDWARE.md) lista lo que hay que verificar con la placa.

Lo que quedó:

- Firmware propio que habla el protocolo de voz v1 (se descartaron xiaozhi-esp32 y ESPHome Voice por usar
  protocolos propios): INMP441 y MAX98357A por I2S, ESP-SR con cancelación de eco y palabra de
  activación "Hi ESP" (no hay modelo en español), conversación con el micrófono abierto y detección de
  frases en el servidor, interrupción mientras habla.
- Audio PCM16 (16 kHz de subida, 22 050 Hz de bajada): en una red local alcanza y evita Opus en los dos lados.
- Portal de configuración por Wi-Fi, OTA por https con vuelta atrás automática.
- Token por dispositivo y registro en **Ajustes > Dispositivos**; aprobación de la cola con el botón
  después de oír la acción (T7) y aviso de pendientes al equipo (T8), sobre el mismo WebSocket.
- LEDs WS2812, tres botones y una OLED opcional con la cara (fase 10).
- Herramientas del equipo para el asistente (volumen, brillo, estado) y recordatorios que suenan sin red,
  con aviso al reconectar (fase 10).
- **Pendiente:** la cámara del equipo (la del computador ya funciona desde el panel, ver `docs/CAMARA.md`), y una pantalla TFT redonda para expresiones más ricas.

Objetivo original: un dispositivo de escritorio que escucha, habla, ve y gesticula.

- ESP32-S3 (N16R8) con micrófono INMP441, amplificador MAX98357A y parlante, cámara (OV2640 u OV5640)
  y una pantalla para la cara. Para expresiones animadas conviene una TFT redonda (GC9A01, 240×240)
  además o en lugar de la OLED.
- Wake word local con ESP-SR; el audio va al backend por WebSocket y la respuesta vuelve como audio y
  como "estado de cara" (escuchando, pensando, hablando, contento, alerta).
- Botones físicos y LEDs WS2812B para aprobar o rechazar la acción pendiente que muestra la pantalla
  (endpoint LAN con token por dispositivo, ya previsto en `docs/SPEC.md` como T7 y T8).
- La cámara solo se activa con un gesto explícito del usuario y nunca sube imágenes sin aviso.

## Fase 6: otras redes

Estado: **hecha en código, probada con APIs simuladas**. Falta probar cada red con una cuenta real
(credenciales propias y, en Meta y TikTok, revisión de la app).

| Red | API | Qué publica | Notas |
| --- | --- | --- | --- |
| Facebook | Meta Graph API v21.0 | Texto o texto con imagen en una página | Token de página. |
| Instagram | Instagram Graph API | Imagen con texto (obligatoria) | Meta descarga la imagen desde un enlace firmado de 1 h: requiere `PUBLIC_URL` https. |
| TikTok | Content Posting API (Direct Post) | Video de hasta 64 MB | Sin auditoría de TikTok solo publica privado: `TIKTOK_PRIVACY=SELF_ONLY`. Renueva el token solo. |
| WhatsApp | WhatsApp Business Cloud API | Mensaje de texto a un número | Fuera de la ventana de 24 h WhatsApp exige plantillas aprobadas. Evolution API queda como experimental y no se usa. |
| Bluesky | Protocolo AT | Texto (300 caracteres) o texto con imagen | Contraseña de aplicación; sin costo ni revisión de app. |
| Telegram | Bot API | Texto o foto con texto en un canal; además aprueba y rechaza | Avisa las pendientes con botones; solo cuentan usuarios y chats permitidos. |

Lo que quedó:

- Mismo patrón para todas: borrador → cola → aprobación humana con hash → ejecución con cupo. El cupo es
  por red y por acción (`facebook_post`, `instagram_post`, `tiktok_post`, `whatsapp_message`, además de
  los de LinkedIn) y se configura con `SOCIAL_PILOT_QUOTA_*`.
- Reglas por red en el servicio (largo del texto, menor en Telegram con foto; imagen obligatoria en Instagram; video solo en TikTok),
  así valen igual desde el MCP, la API y el dashboard. El hash de las publicaciones de LinkedIn no cambió.
- Herramientas MCP `social_draft_post` y `whatsapp_draft_message`; la lista de pendientes muestra la red.
- Dashboard: red en cada tarjeta, filtro por red en Hoy, redactor con red, imagen o video y número de
  WhatsApp, cupos por red en Ajustes, claves de cada red en Ajustes > Conexiones y videos en Materiales.
- Aprobación por Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_CHAT_IDS`, `TELEGRAM_ALLOWED_USER_IDS`).

## Rutinas y proactividad

Estado: **hecha**. El asistente trabaja también cuando no le hablás, con ideas de OpenClaw (rutinas con
cron y tareas en segundo plano) y de Muse (avisar solo lo que importa, nunca de noche). Ninguna corrida
publica ni envía nada: lo que escribe hacia afuera sigue pasando por la cola de aprobación.

- **Rutinas**: un archivo YAML por rutina (`assistant/routines/<id>.yaml`) con un cron en tu zona y un
  pedido. Se crean desde **Organizador > Rutinas** (editor con plantilla) o pidiéndoselo al asistente, que
  confirma antes de guardarla. Por defecto solo leen; `allowWrites: true` las deja anotar en el organizador.
- **Sin nadie mirando**: lo que pediría confirmación falla en vez de quedar pendiente, y las corridas no se
  repiten tras un reinicio ni corren de a más de dos.
- **Tareas en segundo plano**: "investigá esto y avisame" corre aparte con las mismas reglas.
- **Revisión periódica**: avisa tareas vencidas y eventos que empiezan pronto, aunque no haya LLM.
- **Horas de silencio**: lo que llega de noche se guarda y aparece (y se dice por voz) cuando terminan.

## Chat por Telegram

Estado: **hecha, probada con la Bot API simulada**. El mismo asistente del panel se usa desde Telegram,
con la idea de emparejamiento de OpenClaw para que un desconocido no entre por escribirle al bot.

- Chat privado con memoria, herramientas y política compartidas (canal `telegram`); las confirmaciones
  llegan con botones Sí y No que solo valen para esa confirmación.
- Quien escribe por primera vez recibe un código que vence en una hora; se aprueba o descarta en
  **Ajustes > Telegram**, donde también se quitan cuentas.
- Emparejar da acceso al chat; aprobar publicaciones sigue reservado a las listas del servidor.
- Falta probarlo con un bot real (token de @BotFather).

## Habilidades

Estado: **hecha**. Guías en Markdown con el formato `SKILL.md` de Agent Skills y OpenClaw: el asistente ve
solo el nombre y para qué sirve cada una, y lee la que encaja antes de responder. Así aprende a hacer cosas
a tu manera sin agrandar el prompt.

- Tres incluidas: escribir un post de LinkedIn, el resumen del día y planificar la semana.
- **Ajustes > Habilidades**: encender, apagar, copiar y editar una incluida, crear y borrar las propias.
- Las usa en el chat, Telegram, la voz y las rutinas.
- Solo se escriben desde el panel: el asistente no tiene cómo crearlas, así un texto de afuera no deja
  órdenes guardadas. No dan permisos nuevos.
