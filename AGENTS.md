# AGENTS.md — social-pilot

## Contexto

Servidor MCP local para una cuenta propia de LinkedIn, con aprobación humana. Fase A: API oficial solo para publicar; mensajes, invitaciones y perfil se entregan como borradores para que el humano los aplique.

## Fuente de verdad

1. Código, tests y `docs/SPEC.md`.
2. `docs/TAREAS.md` para el backlog.
3. `LECCIONES.md` para correcciones aprendidas.

Si el código y la documentación difieren, gana el código y se corrige la documentación.

## Stack

- pnpm (usar `corepack pnpm`), TypeScript estricto, Node 24+.
- MCP SDK oficial, Zod, Vitest, ESLint.
- Monorepo: `packages/core`, `packages/adapters`, `packages/mcp-server`, `packages/api` (HTTP del dashboard), `apps/dashboard` (React + Vite), `scripts`.
- Docker: `Dockerfile` multi-stage y `docker-compose.yml` (backend, web, mcp).

## Comandos

- `corepack pnpm install`
- `corepack pnpm verify`
- `corepack pnpm build && corepack pnpm e2e` (API y MCP reales con almacenamiento temporal, sin credenciales)
- `corepack pnpm run approve <list|show|approve|reject> [id]`
- `docker compose up --build` (dashboard en http://localhost:8090)
- `corepack pnpm run seed:demo` (datos de ejemplo, sin red)
- `corepack pnpm sim:device` (el ESP32 simulado, con el código C del firmware, contra el servidor de voz; necesita make y gcc o clang) y `corepack pnpm sim:qemu` (el firmware en QEMU; Docker en Linux x86_64)
- `make -C firmware/esp32/test/host` (lógica pura del firmware en la PC); el firmware completo se compila con ESP-IDF 5.3 (`idf.py build` en `firmware/esp32`, también en CI). Las decisiones del equipo van en archivos sin ESP-IDF (`app_logic.c`, `voice_rx.c`, `ui_model.c`), con prueba en la PC; `app_main.c` solo conecta el hardware

## Variables de entorno (LinkedIn OAuth 2.0)

- `LINKEDIN_ACCESS_TOKEN` / `ACCESS_TOKEN` — Access token con scope `w_member_social` (requerido)
- `LINKEDIN_REFRESH_TOKEN` / `REFRESH_TOKEN` — Refresh token para renovación automática (opcional, recomendado)
- `LINKEDIN_CLIENT_ID` / `CLIENT_ID` — Client ID de la app LinkedIn (requerido si hay refresh token)
- `LINKEDIN_CLIENT_SECRET` / `CLIENT_SECRET` — Client Secret de la app LinkedIn (requerido si hay refresh token)
- `LINKEDIN_AUTHOR_URN` — URN del autor (opcional; si falta se obtiene de `/v2/userinfo`, que requiere los scopes `openid` y `profile`)
- `LINKEDIN_API_VERSION` — Versión de la API de Marketing en `YYYYMM` para `Linkedin-Version` (opcional; default `202611`). Se publica en `POST /rest/posts`.

## Variables de entorno (FreeLLMAPI / asistente)

- `LLM_BASE_URL` — URL base del asistente dentro de Docker (default `http://freellmapi:3001/v1`). Solo aplica cuando el proveedor es FreeLLMAPI; nunca pisa la URL de OpenAI/Anthropic/Gemini.
- `FREELMAPI_PORT` — puerto local del contenedor FreeLLMAPI (default `3001`).
- `.env.freellmapi` — `ENCRYPTION_KEY` requerida por la imagen FreeLLMAPI (perfil `llm`). Copiar de `.env.freellmapi.example`.
- La API key unificada `freellmapi-…` se guarda cifrada desde Ajustes > Asistente, como cualquier credencial.

## Variables de entorno (asistente de voz / perfil `voice`)

- `VOICE_AUTH_TOKEN` — token compartido que el ESP32-S3 envía en `auth` (obligatorio en producción). Cada equipo puede tener además su token propio (Ajustes > Dispositivos); solo con ese token un dispositivo aprueba acciones de la cola con el botón.
- `VOICE_HOST_PORT` — puerto local del WebSocket (default `8790`; el contenedor escucha en `8790`).
- `MCP_HTTP_URL` — MCP HTTP que consume la voz (en compose: `http://mcp-http:8788/mcp`).
- `WHISPER_ENGINE` — `server` (default: `whisper-server` con el modelo cargado, en `127.0.0.1`) o `cli` (un proceso por transcripción). Si el servidor falla, esa transcripción se hace con el CLI.
- `WHISPER_MODEL` — `base` (default), `small` o `large-v3-turbo-q5_0`. En Docker obliga a reconstruir la imagen.
- `WHISPER_SERVER_BIN` / `WHISPER_CPP_BIN` / `WHISPER_MODEL_PATH` — binarios y modelo `ggml` de whisper.cpp (la imagen ya los incluye). `WHISPER_MODEL_PATH` gana sobre `WHISPER_MODEL`.
- `VOICE_PLAYBACK_LEAD_MS` — audio que se manda por adelantado (default `400`). El servidor manda al ritmo de reproducción; de eso depende poder interrumpirlo.
- `VOICE_VAD` — `silero` (default, modelo en `packages/voice-server/models`) o `energy`, que es también el respaldo si el modelo no carga o el audio no es de 16 kHz.
- `PIPER_BIN` / `PIPER_MODELS_DIR` / `PIPER_VOICE` — binario, modelos y voz de Piper (la imagen trae `es_AR-daniela-high`).
- `STT_ENGINE` — `whisper-cpp` (default) o `parakeet` (Parakeet TDT 0.6B v3 de NVIDIA, CC-BY-4.0, con el paquete opcional `sherpa-onnx-node`; en Docker, imagen construida con `VOICE_PARAKEET=1`).
- `STT_MODEL_DIR` — carpeta del modelo Parakeet (`encoder*.onnx`, `decoder*.onnx`, `joiner*.onnx`, `tokens.txt`); obligatoria con `STT_ENGINE=parakeet`. No viene en la imagen ni va al repo.
- `STT_THREADS` — hilos de CPU de sherpa-onnx para Parakeet (default `2`, de 1 a 16).
- `TTS_ENGINE` — `speech-server` para sintetizar con un servidor aparte con la API `/v1/audio/speech` (por ejemplo Kokoro-FastAPI); sin definir, Piper.
- `TTS_URL` — base de ese servidor, sin `/v1` ni usuario o contraseña (por ejemplo `http://kokoro:8880`); obligatoria con `TTS_ENGINE=speech-server`.
- `TTS_VOICE` — voz del servidor (por ejemplo `ef_dora` en Kokoro); obligatoria con `TTS_ENGINE=speech-server`. Cada voz tiene su licencia.
- `TTS_MODEL` — modelo que se pide al servidor (default `kokoro`).
- `TTS_SAMPLE_RATE` — frecuencia del PCM que devuelve el servidor (default `24000`, de 8000 a 48000).
- `TTS_API_KEY` — clave del servidor de voz, si la pide (opcional; nunca en la URL).
- `TTS_ENGINE=kokoro` — Kokoro v1.0 en el mismo proceso, con el paquete opcional `sherpa-onnx-node` (Apache-2.0). Usa `TTS_MODEL_DIR` (carpeta del modelo, fuera del repo y de la imagen), `TTS_VOICE` (`ef_dora` por defecto, `em_alex` o `em_santa`), `TTS_SPEED` (default `1.0`) y `TTS_THREADS` (default `2`). En esta CPU es más lento que Piper, que sigue por defecto.
- `VOICE_PARAKEET` — argumento de construcción de la imagen voice: `0` (default) sin `sherpa-onnx-node`, `1` con él (Parakeet o Kokoro).
- `VOICE_QUICK_INTENTS` — `off` apaga el atajo que contesta sin LLM la hora, la fecha, el volumen y "para" (encendido por defecto).
- `VOICE_FILLER` / `VOICE_FILLER_MS` — `off` apaga la frase corta que se dice si el asistente usa una herramienta y no habló en `VOICE_FILLER_MS` (default `700`).
- El STT recibe PCM 16-bit por WebSocket; no graba micrófono. Si falta el binario o el modelo, falla con error visible.
- La respuesta se sintetiza con Piper y vuelve como PCM 16-bit (`audio_start` → binario → `audio_end`); hablar encima o un nuevo `audio_start` del dispositivo la corta hasta que termina de sonar, no solo mientras se sintetiza (barge-in).

## Variables de entorno (MinIO / almacenamiento de objetos)

- `MINIO_ENDPOINT` — Host del servidor MinIO (requerido para usar MinIO; sin él se usa disco local). En Docker compose: `minio`.
- `MINIO_PORT` — Puerto del servidor MinIO (default `9000`).
- `MINIO_USE_SSL` — `true` o `false` (default `false`). Usar `true` si MinIO tiene TLS.
- `MINIO_ACCESS_KEY` / `MINIO_ROOT_USER` — Access key de MinIO (requerido si hay `MINIO_ENDPOINT`).
- `MINIO_SECRET_KEY` / `MINIO_ROOT_PASSWORD` — Secret key de MinIO (requerido si hay `MINIO_ENDPOINT`).
- `MINIO_BUCKET` — Nombre del bucket (default `social-pilot`).

- Credenciales desde el dashboard: `packages/core/src/credentials` (cifradas, AES-256-GCM, clave `SOCIAL_PILOT_SECRET_KEY` o `secret.key`). Tienen prioridad sobre las variables de entorno. Nunca devolverlas completas por la API.

## Reglas

1. La aprobación es humana y real. Ninguna herramienta MCP recibe `confirm=true` ni equivalente. Los esquemas de entrada son estrictos.
2. Toda herramienta con efecto hacia afuera (publicar, enviar) crea una acción `pending` con hash SHA-256 (JSON canónico) y TTL. Solo un humano aprueba o rechaza, desde `scripts/approve.ts`, desde el dashboard web o manteniendo apretado el botón de un dispositivo de voz registrado después de oír la acción (`decide_pending`, con el hash que se le dijo) o con los botones del bot de Telegram (solo usuarios y chats de `TELEGRAM_ALLOWED_*`, con el prefijo del hash que se mostró). Ninguna herramienta MCP ni el LLM aprueban: `decide_pending` solo sale de un botón físico.
   Las herramientas del organizador (tareas, notas, recordatorios, agenda, memoria) editan datos locales de la propia persona: no pasan por la cola, y las que borran llevan `destructiveHint` para que el asistente pida confirmación.
3. `linkedin_execute_approved` solo ejecuta acciones `approved` y vigentes, en la red de la acción (LinkedIn, Facebook, Instagram, TikTok, Telegram, Bluesky o WhatsApp), con el cupo de esa red.
4. No implementar la fase B (navegador/Playwright). El adapter queda desactivado y lanza error. WhatsApp va por la Cloud API oficial o por el enlace `wa.me`. Única excepción, pedida por el dueño del proyecto sabiendo que va contra las reglas de WhatsApp: `apps/whatsapp-extension` envía desde la sesión de WhatsApp Web de la persona. Va apagada por defecto, de a un mensaje, siempre con aprobación humana de ese destinatario y texto, sin envíos masivos, sin leer chats y sin librerías que imiten el protocolo (whatsapp-web.js, Baileys, Evolution API). No extenderla a otras redes.
5. No simular éxito. Sin OAuth, red o implementación, devolver error visible.
6. No llamar a `linkedin.com` ni a las APIs de Meta, TikTok, WhatsApp, Telegram o Bluesky en tests ni en tareas de este repo. Usar `FakeAdapter` o un fetch falso. Los tests de `web_search` y `web_read` usan fetch falso o un servidor local, nunca internet.
7. No agregar secretos, tokens ni datos personales al repo ni a los logs.
8. No usar `pkill`, `killall`, `fuser` ni kills por nombre. Solo PID o PGID verificado.
9. No inventar límites, IDs, URNs ni resultados de API.
10. La cámara solo se usa si la persona lo pide con un botón o hablando, nunca por decisión del modelo. Las fotos no se guardan, las caras no salen del navegador y reconocer una cara nunca aprueba, autentica ni abre nada (`docs/CAMARA.md`).
11. Cambios chicos, con test y sin romper `corepack pnpm verify`.

## Definition of done

- `corepack pnpm verify` pasa.
- Tests nuevos cubren el comportamiento y fallan si se rompe.
- Documentación actualizada si cambió el contrato.
- Sin secretos ni llamadas externas en tests.

## Skills

- `skills/core`: configuración, cupos, auditoría, acciones.
- `skills/adapters`: API oficial, fake y navegador desactivado.
- `skills/mcp-server`: herramientas MCP y validación estricta.
- `skills/tests`: tests deterministas, sin red y con relojes controlados.

## Evidencia

Reportar archivo:línea, comando ejecutado y resultado. Si algo no se pudo verificar, decirlo.
