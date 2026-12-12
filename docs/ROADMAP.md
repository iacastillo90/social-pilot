# Roadmap de social-pilot

Visión: un asistente personal que te ayuda a mantener tu presencia en redes sociales a partir de tu propia
información, que conversa contigo por texto o voz, y que nunca publica nada sin tu aprobación. Empieza en
LinkedIn, se extiende a otras redes y termina viviendo también en un dispositivo físico con cara propia.

Reglas que valen para todas las fases:

- Solo APIs oficiales de cada red. Nada de scraping ni automatización por navegador (ver `docs/SPEC.md`).
  Única excepción, decidida por el dueño del proyecto: Evolution API para responder WhatsApp desde la cuenta propia.
- El humano aprueba cada acción con efecto. Ninguna herramienta del agente aprueba por su cuenta.
- Cupos diarios, auditoría append-only y verificación de hash antes de ejecutar.
- Sin secretos en el repo. Todo dato personal vive en el almacenamiento local del usuario.

## Estado de la integración

Plan aprobado el 2026-12-12 para unir todos los componentes en un `docker compose` de pruebas. Cada etapa
cierra con un PR y un criterio que se prueba con Docker.

| Etapa | Qué incluye | Estado |
| --- | --- | --- |
| 0. Base limpia | Healthcheck de `mcp-http`, quitar código muerto, documentación al día | En curso |
| 1. LLM unificado con FreeLLMAPI | Servicio `freellmapi` en el compose; un solo cliente LLM para API y voz | Pendiente |
| 2. Backend de voz | Cliente MCP oficial, tool calls bien leídas, STT con whisper.cpp y TTS con Piper locales (FreeLLMAPI como respaldo) | Pendiente |
| 3. Servidor del ESP32 en Docker | `voice-server` con token por dispositivo, respuesta en audio y simulador del ESP32 | Pendiente |
| 4. Agente pilot-dev y OpenCode | Configuración versionada en `agent/`, conectada al MCP por HTTP y a FreeLLMAPI | Pendiente |
| 5. Firmware y aprobación física | `firmware/` con ESP-IDF y ESP-SR; aprobar con botones vía la API | Pendiente |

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

## Fase 2: perfil a partir del CV e información pública (completada)

Implementado en el dashboard (Perfil: perfil formal, fuentes públicas, plan editorial, datos y materiales), en
`packages/core/src/persona`, `packages/api/src/{research,llm,persona}.ts` y la herramienta MCP de solo lectura
`linkedin_get_persona`. Detalle en `docs/SPEC.md` §3.1.

Queda pendiente un botón explícito para borrar un dato del perfil (hoy se borra vaciando el campo).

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

Objetivo: hablar con el asistente desde el dashboard.

- Panel de chat en el dashboard conectado al agente (pilot-dev / OpenCode) a través del gateway
  FreeLLMAPI, con historial guardado localmente.
- Botón de micrófono: voz a texto, respuesta en streaming y texto a voz, con interrupción (barge-in).
- El chat puede pedir borradores, pero las acciones con efecto siguen pasando por la cola de aprobación,
  que se puede resolver desde el mismo chat con un botón explícito.

## Fase 4: otras redes

Objetivo: repetir el patrón adapter + cola + cupos en más plataformas, cada una con su API oficial.

| Red | API | Notas |
| --- | --- | --- |
| Facebook e Instagram | Meta Graph API | Requiere cuenta profesional y revisión de la app. |
| WhatsApp | Evolution API (activa) y Cloud API (apagada) | Evolution API es no oficial: solo para responder desde la cuenta propia, con aprobación. La Cloud API oficial queda implementada y apagada por defecto. |
| TikTok | Content Posting API | Publicación privada hasta que TikTok audite la app. |
| Telegram | Bot API | Útil además como canal de aprobación móvil. |

El dashboard pasa a filtrar por red y los cupos se definen por red y por acción.

## Fase 5: asistente físico con ESP32-S3

Objetivo: un dispositivo de escritorio que escucha, habla, ve y gesticula.

- ESP32-S3 (N16R8) con micrófono INMP441, amplificador MAX98357A y parlante, cámara (OV2640 u OV5640)
  y una pantalla para la cara. Para expresiones animadas conviene una TFT redonda (GC9A01, 240×240)
  además o en lugar de la OLED.
- Wake word local con ESP-SR; el audio va al backend por WebSocket y la respuesta vuelve como audio y
  como "estado de cara" (escuchando, pensando, hablando, contento, alerta).
- Botones físicos y LEDs WS2812B para aprobar o rechazar la acción pendiente que muestra la pantalla
  (endpoint LAN con token por dispositivo, ya previsto en `docs/SPEC.md` como T7 y T8).
- La cámara solo se activa con un gesto explícito del usuario y nunca sube imágenes sin aviso.
