# LECCIONES.md — linkedin-assistant

Formato: `YYYY-MM-DD — síntoma — causa — corrección — test que lo cubre`.

No borrar entradas. Agregar una nueva línea por lección.
2026-12-07 — el test "resets usage when date changes" fallaba entre las 21:00 y 24:00 de Santiago — calculaba "hoy" y "ayer" en UTC mientras el cupo usa la fecha local de la zona configurada — usar `localDate(timezone)` en código y tests — `packages/core/tests/quota.test.ts`
2026-12-07 — `linkedin_execute_approved` marcaba `executed` y auditaba antes de llamar a LinkedIn, y una falla dejaba una publicación "ejecutada" que nunca existió — orden invertido y bloqueo solo en memoria — reservar como `executing` en disco, llamar a LinkedIn y recién entonces cerrar `executed` o `failed` — `packages/core/tests/service.test.ts`
2026-12-07 — dos procesos (MCP y dashboard) podían pisarse el `audit.json` y el `quota.json` — cada store cacheaba el archivo en memoria — releer bajo lockfile en cada escritura — `packages/core/tests/service.test.ts` ("publishes only once when two executions race")
