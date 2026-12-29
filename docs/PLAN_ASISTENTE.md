# Plan del asistente

Estado de las fases de `PROMPT_ORQUESTADOR.md`. Se actualiza al cerrar cada tarea, para poder retomar.
Estados: pendiente, en curso, hecha, bloqueada. Evidencia: **probado** (código real), **simulado** (dobles o
servicios falsos) y **pendiente** (hardware, credenciales o red que no hubo).

## Fase 0: línea base (24-12-2026, commit `8aaa3af`)

Node 24.24.0, Linux x64, 4 núcleos.

| Comando | Resultado |
|---|---|
| `corepack pnpm verify` (tipos, lint y pruebas) | 623 pruebas en 87 archivos, en verde |
| Cobertura | líneas 89,16 %, sentencias 85,85 %, funciones 84,4 %, ramas 77,09 % |
| `corepack pnpm build` y dashboard | en verde |
| `corepack pnpm e2e` | en verde |
| `make -C firmware/esp32/test/host` | en verde |

Coincide con la referencia. El problema 1.1 se reprodujo en `packages/voice-server/tests/barge-in.test.ts`: la
prueba falla en `8aaa3af` porque `audio_stop` nunca llega.

## Fase 1: voz

| Tarea | Responsable | Depende de | Estado | Evidencia |
|---|---|---|---|---|
| 1.1 Interrupción y ritmo de envío | Voz (ritmo), cerrada por el orquestador | — | hecha | probado: `barge-in.test.ts`, `pacing.test.ts`, `playback.test.ts`. Pendiente: oírlo en la placa |
| 1.2 Micrófono sin bloqueo | Firmware, cerrada por el orquestador | — | hecha | probado: compila con ESP-IDF 5.3.2. Simulado en PC: `make -C firmware/esp32/test/host`. Pendiente: la placa |
| 1.3 Transcripción con proceso persistente | Voz (transcripción), cerrada por el orquestador | — | hecha | probado: `whisper-server.test.ts` (servidor falso) y medición con los binarios y modelos reales |
| 1.4 Fin de frase | Orquestador | 1.1 a 1.3 | hecha | probado: `silero.test.ts` y medición. Voces sintéticas |
| Origen y licencias de lo reutilizado | Licencias | — | hecha | `docs/REUTILIZACION.md`, `THIRD_PARTY_NOTICES.md` |
| Revisión de la fase | Revisor | todo lo anterior | hecha | nada grave; 2 fallos medios corregidos con prueba (ver abajo) |

## Cierre de la fase 1

Node 24.24.0: tipos, lint, 699 pruebas en 93 archivos, build, dashboard, e2e y pruebas de firmware en PC, en verde.
Cobertura: líneas 89,95 %, sentencias 86,73 %, funciones 85,36 %, ramas 77,74 %. `git diff 8aaa3af` no toca WhatsApp.

## Fase 2: aprobar y ejecutar (26-12-2026)

La hizo el orquestador en orden (los cambios comparten archivos); el Revisor la revisó aparte.

| Criterio | Estado | Evidencia |
|---|---|---|
| Aprobar en el dispositivo, Telegram o el panel ejecuta, y se dice antes de decidir | hecho | probado: `telegram.test.ts`, `approvals.test.ts`, `server.test.ts`, `contract.test.ts` |
| Ejecuta la API; la voz deja el pedido sin credenciales | hecho | probado: `executor.test.ts` y `scripts/e2e.mjs` con procesos reales |
| Sin esperar el sondeo de 30 s | hecho | probado: unos 200 ms con el programador apagado (`e2e`) |
| Resultado en el canal donde se aprobó | hecho | simulado: Bot API falsa y cliente de voz de prueba |
| Doble pulsación, dos canales y reinicio: como máximo un envío | hecho | probado: `approve-execute.test.ts`; `e2e` con SIGKILL a mitad. El destino es un conector simulado |
| Resultado incierto marcado y sin reintento | hecho | probado: `uncertain.test.ts`, `connectors.test.ts`, `e2e` |
| Editar invalida la aprobación | hecho | probado: cola y voz (hay que oír el texto nuevo completo) |
| Lo aprobado antes no se dispara | hecho | probado: `approve-execute.test.ts`, `e2e` |
| WhatsApp no cambia | hecho | probado: `approve-execute.test.ts`, `telegram.test.ts`, `uncertain.test.ts`; sus archivos no están en el diff |

Cierre, Node 24.24.0: tipos, lint, 729 pruebas en 96 archivos, build, dashboard, e2e y firmware en PC, en verde.
Cobertura: líneas 90,23 %, sentencias 86,98 %, funciones 85,81 %, ramas 78,20 %.

El Revisor no encontró envíos dobles. Sí 2 fallos graves (por voz se podía aprobar un texto editado o que no se había
oído), 3 medios (un aviso de Telegram fallido frenaba a los demás; el apagado cortaba conectores en curso; una llamada
fallida cortaba otra del mismo conector) y 3 leves. Los graves y medios están corregidos con prueba.

**Pendiente:** la placa (botón, frase y resultado oídos), Telegram real y redes reales con credenciales.

Riesgos y decisiones:
- Un error 5xx o un corte al publicar ahora es "resultado incierto" y gasta cupo: puede no haber salido. Se prefirió eso a
  arriesgar un envío doble.
- TikTok solo confirma que recibió el video; el mensaje lo dice. Desde el 28-12-2026 se consulta después el estado final
  y un rechazo se avisa (ver `docs/SPEC.md`).
- Si la red publica y justo falla el guardado, la acción queda "publicándose" hasta 15 minutos y después incierta.
- La CLI (`approve`) solo aprueba, como antes.
- Un pedido que no empezó en 15 minutos se retira; la acción sigue aprobada para ejecutarla a mano.

## Fase 3: ESP32 simulado (26-12-2026)

| Qué pide el plan | Estado | Evidencia |
|---|---|---|
| Nivel A: cliente que habla como el firmware, con fallas de red | hecho | simulado: `corepack pnpm sim:device`, 26 escenarios. Corre el código C del equipo, no una copia |
| Nivel B: máquina de estados sin hardware, con ASan y UBSan | hecho | probado en PC: `make -C firmware/esp32/test/host` |
| Nivel C: QEMU con red, NVS, autenticación y un turno | hecho | emulado: `corepack pnpm sim:qemu`. Memoria externa, FreeRTOS y cliente WebSocket de verdad; audio, luces y Wi-Fi de mentira |
| Determinista | hecho | probado: dos corridas dan los mismos WAV, líneas de tiempo e informe |
| Variante `--real` | hecho | probado en PC con Whisper base y Piper. La voz de la persona también es de Piper |
| En la CI | hecho | trabajo "Equipo simulado" |
| `docs/PRUEBA_HARDWARE.md` | hecho | pendiente: correrla con la placa |

**Fallos que mostró y quedaron corregidos** (detalle en `LECCIONES.md`): recordatorios que no sonaban nunca si la red se
cortaba sin aviso; la conversación se cortaba con un atasco corto; un equipo borrado seguía conectado; y "cancelar" se
perdía con la red atascada.

**Diferencias con el plan.** El parlante simulado usa 512 KB, como el firmware desde la fase 1, y no los 128 KB que dice el
plan. QEMU es el 9.2.2 de Espressif: el 9.0 de la imagen de ESP-IDF 5.3.2 no emula la memoria externa del S3.

**Riesgos:**
- Si el equipo pierde la luz justo cuando el servidor dice un resultado o un aviso, se da por dicho (queda en el panel).
- Con el corte más desfavorable, la campana suena hasta 35 s tarde.
- Si la red se corta entre que el recordatorio se oyó entero y el aviso de fin, suena la campana y se cuenta otra vez.
- Un equipo borrado todavía puede sonar la campana de los recordatorios que tenía guardados (hasta 48 h), sin decir cuáles.
  Se prefirió eso a perderlos si el registro falla un momento.

## Mediciones de la fase 1

En 4 núcleos, con frases en español generadas con Piper (voces `es_AR-daniela-high` y `es_MX-claude-high`). **No hay voz
humana real en español en estas mediciones**: sirven para comparar opciones, no como error esperable en uso.

**Micrófono con el parlante trabado 2 s** (modelo en PC): antes se perdían 9 bloques de 20 y `audio_stop` se atendía a
los 2134 ms; ahora no se pierde ninguno y se atiende a los 101 ms.

**Transcripción** (`scripts/bench-stt.ts`; 24 frases, limpias y con ruido rosa a 10 dB; WER es la parte de palabras mal):

| Motor y modelo | p50 | p95 | Memoria | WER limpio | WER con ruido |
|---|---|---|---|---|---|
| cli base (antes) | 1259 ms | 1340 ms | 283 MB | 19,7 % | — |
| **server base (ahora)** | 1120 ms | 1250 ms | 311 MB | 19,7 % | 28,8 % |
| cli small | 3916 ms | 4563 ms | 751 MB | 16,7 % | — |
| server small | 3301 ms | 3850 ms | 779 MB | 16,7 % | 20,2 % |

Tiempos con audio limpio. El proceso persistente ahorra poco aquí (unos 140 ms con base) porque lo que pesa es
transcribir, no cargar. `base` sigue por defecto; `small` conviene con una CPU más rápida. `large-v3-turbo-q5_0`: sin medir.

**Fin de frase** (12 frases: seguidas y con una pausa de 0,6, 1,0 o 1,5 s en el medio):

| | Energía | Silero |
|---|---|---|
| Cortes en pausas de 0,6 s: silencio / ruido 20 dB / 10 dB | 1 / 6 / 6 de 12 | 0 / 2 / 1 de 12 |
| Cortes en pausas de 1,0 y 1,5 s | todas | todas |
| Cortes sin pausa, ruido 10 dB | 2 de 12 | 0 |
| Fin de frase que nunca llega, ruido 10 dB | 5 de 48 | 0 |
| Fin de frase detectado en silencio, p50 / p95 | 740 / 770 ms | 808 / 833 ms |
| Turnos falsos en 60 s de golpes y teclas | 45 | 0 |
| Costo por trozo de 32 ms | despreciable | 0,9 ms (p95 1,6) |

Se adopta Silero. Smart Turn v3.2 no se adopta: sumado a cualquiera de los dos detectores no bajó los cortes (con Silero en
silencio, 24 de 36 con y sin él), llevó el p95 a unos 2 s y cuesta 69 ms por consulta. Las voces sintéticas pueden
perjudicarlo, porque se guía por la entonación. Las pausas de 1 s o más siguen cortando la frase: lo que se dice antes de
la respuesta se suma a lo anterior.

## Fase 4: bandeja de entrada simulada (26-12-2026, en curso)

| Tarea | Estado | Evidencia |
|---|---|---|
| Modelo único de mensaje entrante, deduplicado por canal e id, con cursor y retención | hecha | probado: `packages/core/tests/inbox.test.ts` |
| Correo: adaptador IMAP y SMTP propio detrás de una interfaz | hecha | probado contra GreenMail: `packages/adapters/tests/email.test.ts` (en la CI con el servicio GreenMail) |
| Juego de datos: 40 correos en español con hilos, adjuntos, repetidos, spam y 8 inyecciones | hecha | `sim/inbox/dataset.ts` |
| `corepack pnpm sim:inbox`: cargar, leer dos veces y reiniciar sin duplicar; ninguna inyección escribe | hecha | simulado: 25 de 25 chequeos, con un modelo falso que obedece cada inyección y un control que muestra que sin la marca de contenido externo sí escribiría |
| Respuesta de correo por la cola (aprobar entrega uno, rechazar ninguno) | hecha | `ActionService.queueEmailReply` la deja como llamada del conector propio "email" (destinatarios, asunto y texto completos); `createEmailReplyExecutor` la manda por SMTP, con resultado incierto si se corta. Simulado en `sim:inbox`: dos procesos a la vez, un solo correo en GreenMail; rechazada, ninguno. La API la conecta con `EMAIL_*` (`routeConnectorCall`: el id de conector "email" queda reservado para que un servidor MCP no pueda recibir esas respuestas) |
| Rutina de bandeja: agrupar, marcar lo urgente con el motivo, resumir y proponer respuestas | a medias | plantilla `bandeja-de-entrada` en Rutinas (solo lee; las respuestas se proponen en el chat con `inbox_draft_reply`). Falta medir con un LLM real cuánto acierta la urgencia contra el juego de datos |
| Google por MCP (`google_workspace_mcp`, solo lectura) con servidor falso | hecha (simulado) | Conectores tiene "Solo lectura": el modelo ve solo lo que el servidor marca de lectura, lo demás queda prohibido aunque Ajustes diga otra cosa, y una llamada aprobada antes no se ejecuta. Probado con un servidor MCP falso con los nombres de `google_workspace_mcp`. Sin probar contra Google: si el servidor real no marca sus lecturas, en solo lectura no queda ninguna herramienta |
| Notas de voz de Telegram con Bot API falsa y `ffmpeg` | hecha (simulado) | el bot descarga la nota (hasta 2 minutos), la pasa a PCM con `ffmpeg` real, la transcribe, muestra «Escuché: …» y contesta. Probado con Bot API falsa y `ffmpeg` real. Con `VOICE_TRANSCRIBE_URL` la API manda la nota al servidor de voz (`POST /transcribe`, con un pase corto firmado con el secreto compartido; la imagen de voz suma `ffmpeg`). Probado con pruebas de las dos puntas; sin probar con Whisper real ni con Telegram real |
| Herramientas del asistente: `inbox_list`, `inbox_read` (contenido externo) e `inbox_draft_reply` (solo a quien escribió, a la cola) | hecha | probado en pruebas y en `sim:inbox` contra GreenMail |
| Correo en la API: lectura periódica a la bandeja con `EMAIL_*` | hecha | probado: `emailAccountFromEnv` y `routeConnectorCall`; e2e en verde. Sin probar con un proveedor real |
| `docs/CREDENCIALES.md` y `corepack pnpm run doctor` | hecha | `scripts/doctor.test.ts`: no muestra valores, exige los tokens en producción, marca pares incompletos y formatos. Se llama con `run` porque `pnpm doctor` es un comando de pnpm. Las variables del correo están en `.env.example` |
| Tabla de utilidad con un LLM local | pendiente | con el modelo falso solo se afirma que el flujo funciona |

Decisión: `postal-mime` en vez de `mailparser` (ver `docs/REUTILIZACION.md`, fase 4).

## Fase 5: extras (26-12-2026, en curso)

| Pieza | Estado | Evidencia |
|---|---|---|
| Voz y tono: dialecto configurable, español neutro por defecto | hecha (texto) | `ASSISTANT_DIALECT=neutro\|rioplatense`; `packages/assistant/tests/dialect.test.ts` y `pnpm run doctor`. Las instrucciones internas del prompt siguen escritas con voseo; solo cambia cómo responde. Sin medir con un LLM real |
| Voz y tono: otra voz de Piper y Kokoro, con muestras WAV | pendiente | Hugging Face bloqueado desde este entorno: no se pudieron bajar voces ni sacar sus hashes. La voz ya se cambia con `PIPER_VOICE` y sus hashes en el Dockerfile |
| Home Assistant (simulador con luces, enchufe, sensor y cerradura) | hecha (simulado) | Se conecta como conector MCP (el servidor MCP propio de Home Assistant, como servicio aparte). Cerraduras, alarmas, portones, válvulas y sirenas van siempre a la cola, aunque la herramienta esté permitida, por dominio, entidad o nombre (`sensitiveHomeTarget`). Probado con un Home Assistant falso por MCP: `packages/assistant/tests/home-assistant.test.ts`. Sin probar contra un Home Assistant real; falta revisar hoy si conviene su API REST en vez del MCP |
| Cámara (contrato y simulador con imágenes fijas) | a medias | contrato en `docs/CAMARA.md` (solo con gesto, LED, no se guarda, nunca en segundo plano). La cámara del computador ya funciona desde el panel (foto con botón o hablando, y saludo por cara); falta la del equipo y su simulador |
| Palabra de activación propia (informe de viabilidad con microWakeWord) | hecha (informe) | `docs/PALABRA_DE_ACTIVACION.md`: sin mediciones (Hugging Face bloqueado); recomienda medir primero un modelo ya entrenado en la placa |

## Ola 6: más funciones útiles con repos abiertos (26-12-2026, propuesta)

Licencias revisadas en el registro de npm el 26-12-2026. Todas compatibles con Apache-2.0. Cada punto, apagado por
defecto y con pruebas en simulación.

| Pieza | Repo y licencia | Qué suma | Esfuerzo | Estado |
|---|---|---|---|---|
| Calendarios propios por CalDAV | `natelindev/tsdav`, MIT | "¿Qué tengo mañana?" con los calendarios de verdad (iCloud, Nextcloud, Fastmail, Google por CalDAV), en el chat, Telegram, rutinas y voz. Solo lectura | bajo | **hecha (simulado)**: `calendar_external_list`, probado contra Radicale en la CI. Sin probar con un proveedor real |
| Mejor lectura de páginas | `mozilla/readability`, Apache-2.0 (con `linkedom`, ISC) | `web_read` saca el artículo y no el menú ni los avisos: mejores resúmenes y menos texto ajeno para el modelo | bajo | **hecha**: con `htmlparser2` 12 forzado (domutils 4, sin avisos); si no hay un artículo claro, sigue el corte propio. Probado con páginas de prueba |
| Bandeja de salida durable y evaluaciones por escenario | `openclaw/openclaw`, MIT (`src/infra/outbound/delivery-queue*`, `qa/scenarios`) | Puntos 5 y 6 de la fase 6 del plan: reintentos seguros y casos en YAML que corren al cambiar de modelo o de prompt. Tomar la idea o portar módulos chicos, con aviso de copyright | medio | **evaluaciones hechas**: `qa/scenarios/*.yaml` (8 casos: memoria, permisos, inyección, voz y proactividad) y `corepack pnpm eval`, en la CI con el modelo falso; `--llm` las corre con el modelo de Ajustes. Idea tomada, sin código copiado. **Bandeja de salida**: la cola ya ejecutaba una sola vez, marcaba lo incierto y no lo reintentaba (fase 2); se suma que lo que seguro no salió por una falla pasajera (`NotSentError` con `retryable`, hoy el correo) se reintenta dos veces más, con cada reintento en la auditoría |
| Navegador aislado | `microsoft/playwright-mcp`, Apache-2.0 | Leer páginas que necesitan JavaScript, como servicio aparte, solo lectura, con lista de dominios y sin red interna. Primero el documento de amenazas (punto 8 del plan); nada de redes sociales | medio-alto | diseño y riesgos en `docs/NAVEGADOR_AISLADO.md`; sin código hasta que Ivan decida |
| Voz Kokoro en español | `hexgrad/kokoro`, Apache-2.0 (`kokoro-js` o `Kokoro-FastAPI`, Apache-2.0) | Una voz más natural en español neutro, como servicio aparte; hay que revisar la licencia de cada voz | medio | **a medias**: el servidor de voz habla con cualquier servidor `/v1/audio/speech` (`TTS_ENGINE=speech-server`), probado con uno falso. Falta levantar Kokoro-FastAPI, revisar la licencia de la voz y generar las muestras WAV: Hugging Face está bloqueado desde este entorno |

Descartados por ahora: `mem0` (Apache-2.0) porque el repo ya tiene memoria con bloques, inferidos y búsqueda;
`chrono-node` (MIT) porque el modelo ya resuelve las fechas relativas; `ical.js` (MPL-2.0) porque el servidor CalDAV ya
expande las repeticiones.

## Fase 7: lista para producción, con varios agentes (26-12-2026, en curso)

Ivan dio el visto bueno a las 15:50 de Santiago. Cuatro agentes trabajan a la vez, encima del #74, cada uno en su rama y
su PR en borrador, sin fusionar. Cada agente toca solo sus archivos, para que los PR no choquen. Mismas reglas de siempre:
sin red real en pruebas, sin secretos, lo simulado se llama simulado y nadie aprueba en nombre de Ivan.

| Rama | Qué busca | Archivos que le tocan | Ideas de repos abiertos |
|---|---|---|---|
| `fase-7/stt-parakeet` | Transcribir más rápido que Whisper base, medido con las frases de prueba | `packages/voice-backend/`, `scripts/bench-stt.ts`, líneas de voz de `.env.example` | sherpa-onnx (Apache-2.0) con Parakeet TDT 0.6b v3 (CC-BY-4.0, pide crédito) |
| `fase-7/seguridad` | Revisar y cerrar fallas reales de seguridad, con una prueba por arreglo | `packages/api/`, `packages/mcp-server/`, `packages/core/src/auth`, `packages/core/src/web`, `packages/core/src/credentials` | Guías de OWASP, ideas de OpenClaw |
| `fase-7/respuestas` | Mejores respuestas: más escenarios de evaluación y ajustes al modo de hablar y planear | `qa/`, `scripts/eval*`, `packages/core/src/persona`, `packages/core/src/planner`, `packages/assistant/` | promptfoo (MIT) como modelo de pruebas, OpenClaw |
| `fase-7/despliegue` | Imágenes y despliegue más seguros y livianos, y la CI que lo revise | `Dockerfile`, `docker/`, `docker-compose.yml`, `.github/workflows/`, `docs/DEPLOY.md` | Trivy (Apache-2.0) para revisar imágenes |

Un agente que agregue una dependencia anota su licencia en `THIRD_PARTY_NOTICES.md` y `docs/REUTILIZACION.md`. Esos dos
archivos pueden chocar al fusionar, y el choque se resuelve juntando las dos anotaciones. Lo que quede sin medir o sin
terminar se dice en el PR.

## Contratos compartidos

Los define el orquestador. Un agente que necesite cambiarlos lo propone, no lo hace.

**Ritmo de voz (protocolo v1, sin mensajes nuevos).**
- El servidor manda el audio al ritmo de reproducción con un adelanto máximo de `VOICE_PLAYBACK_LEAD_MS` (400
  por defecto) más un trozo. Un trozo binario dura como mucho 100 ms.
- `audio_end` significa "no viene más audio de este turno" y sale con el último trozo; el equipo todavía puede
  tener audio por reproducir.
- El turno sigue en `speaking` hasta el fin estimado de la reproducción, más un margen de 200 ms. Hasta entonces,
  una interrupción manda `audio_stop`. Después sale `state` con `listening` o `idle`.
- Después de `audio_stop` no sale ningún binario del turno viejo. Un `audio_start` posterior es audio nuevo y el
  equipo no lo puede borrar con el viejo.
- El protocolo 0 recibe el mismo ritmo, sin mensajes nuevos.

**Transcripción.** `voice-backend` expone la interfaz `SpeechToText` (`transcribeBuffer(pcm, sampleRate, signal)` y
`cleanup()`); `voice-server` no sabe qué motor hay detrás.

## Decisiones y riesgos

- Fases 0 y 1 van en una sola rama y un solo PR: la fase 0 no cambia código.
- Los agentes de 1.1, 1.2 y 1.3 se cortaron por un límite de uso antes de terminar. El orquestador revisó, completó y
  probó su trabajo. La 1.4 la hizo entera, porque dependía de las tres.
- El fin de la reproducción es una estimación del servidor. Si la red retrasa el audio más de unos 200 ms, el final de la
  respuesta puede sonar cuando el turno ya cerró, y hablar encima ahí no lo corta.
- El Revisor encontró que un aviso cortado antes de sonar se perdía y que `whisper-server` podía quedar huérfano si
  Node moría durante el arranque. Los dos están corregidos. Con SIGKILL a Node fuera de Docker, whisper sigue vivo.
- Los avisos que esperan un equipo libre están en memoria: reiniciar la voz los pierde (quedan en el panel). Lo que
  sonó sin conexión se cuenta una sola vez: si se corta, no se repite.
- Silero usa cerca del 5 % de un núcleo por micrófono abierto, en el mismo hilo que marca el ritmo del audio. Con muchos
  equipos a la vez conviene `VOICE_VAD=energy`.
- Con `wss://` el ESP32 envía y recibe a la vez sobre la misma sesión TLS: falta probarlo en la placa.
- Decisiones del dueño, en `docs/REUTILIZACION.md`: la voz `es_AR-daniela-high` si hay uso comercial, y la GPL de espeak-ng si
  se distribuye la imagen.
