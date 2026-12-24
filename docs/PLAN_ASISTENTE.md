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
| 1.1 Interrupción y ritmo de envío | Voz (ritmo) | — | en curso | |
| 1.2 Micrófono sin bloqueo | Firmware | — | en curso | |
| 1.3 Transcripción con proceso persistente | Voz (transcripción) | — | en curso | |
| 1.4 Fin de frase | Voz (fin de frase) | 1.1 a 1.3 | pendiente | |
| Origen y licencias de lo reutilizado | Licencias | — | en curso | |
| Revisión de la fase | Revisor | todo lo anterior | pendiente | |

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
