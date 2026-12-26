# LECCIONES.md — linkedin-assistant

Formato: `YYYY-MM-DD — síntoma — causa — corrección — test que lo cubre`.

No borrar entradas. Agregar una nueva línea por lección.
2026-12-07 — el test "resets usage when date changes" fallaba entre las 21:00 y 24:00 de Santiago — calculaba "hoy" y "ayer" en UTC mientras el cupo usa la fecha local de la zona configurada — usar `localDate(timezone)` en código y tests — `packages/core/tests/quota.test.ts`
2026-12-07 — `linkedin_execute_approved` marcaba `executed` y auditaba antes de llamar a LinkedIn, y una falla dejaba una publicación "ejecutada" que nunca existió — orden invertido y bloqueo solo en memoria — reservar como `executing` en disco, llamar a LinkedIn y recién entonces cerrar `executed` o `failed` — `packages/core/tests/service.test.ts`
2026-12-07 — dos procesos (MCP y dashboard) podían pisarse el `audit.json` y el `quota.json` — cada store cacheaba el archivo en memoria — releer bajo lockfile en cada escritura — `packages/core/tests/service.test.ts` ("publishes only once when two executions race")
2026-12-24 — hablarle encima al asistente no lo callaba: seguía hasta terminar la respuesta — el servidor mandaba todo el audio en cuanto Piper lo generaba (mucho más rápido de lo que suena) y daba el turno por terminado, así que `audio_stop` nunca salía — mandar al ritmo de reproducción con 400 ms de adelanto y mantener el turno abierto hasta que termina de sonar — `packages/voice-server/tests/barge-in.test.ts`
2026-12-24 — con el parlante ocupado, el ESP32 dejaba de mandar micrófono y perdía audio — la tarea que recibe del WebSocket esperaba lugar en la cola de audio con el cliente bloqueado — cola que nunca espera, con generaciones para descartar lo viejo, y candado de envío separado — `firmware/esp32/test/host/test_play_queue.c`
2026-12-24 — golpes y teclas abrían turnos falsos y, con ruido, el fin de frase se adelantaba o no llegaba — el detector solo miraba el volumen — Silero VAD, con el detector por energía de respaldo — `packages/voice-server/tests/silero.test.ts`
