# AGENTS.md — social-pilot

Reglas para cualquier agente de IA que trabaje en este repo. Son obligatorias.
Si algo de aquí choca con una tarea, gana este archivo: detente y pregunta.

## 1. Fuente de verdad (lee antes de escribir código)
1. La tarea asignada y sus **criterios de aceptación**.
2. `docs/SPEC.md` (contratos y principios) y `docs/TAREAS.md` (alcance de cada tarea).
3. El código y los tests existentes del paquete que vas a tocar.
4. La skill del área: `skills/{core,adapters,mcp-server,tests}/SKILL.md`.
5. `LECCIONES.md`: errores previos que no deben repetirse.

## 2. Cero alucinaciones
- **No inventes** APIs, funciones, rutas, paquetes, opciones ni endpoints. Antes de usar
  algo, confírmalo con `rg`/`grep` en el repo o en `node_modules/<paquete>`.
- Si necesitas algo que no existe o no puedes confirmar: escribe **NO ENCONTRADO**,
  detente y explica qué falta. No lo supongas.
- No agregues dependencias sin que la tarea lo pida. Si crees que hace falta una,
  propónla y espera.
- Al afirmar algo sobre el código, cita `archivo:línea`.
- **Nunca digas "funciona" ni "pasa" sin haber corrido el comando en esta ejecución.**
  Pega las líneas reales de la salida (copiadas, no parafraseadas), nunca las que
  "deberían" salir. Los números (tests, archivos, líneas) se copian, no se calculan.

## 3. Flujo de trabajo (siempre en este orden)
0. **Rama:** desde `main` actualizado, crea `agent/<id-tarea>` (ej. `agent/t2`) y trabaja
   solo ahí. **Nunca hagas commit en `main`**: el merge lo hace el humano.
1. **Entender:** resume en 3 líneas qué vas a hacer y qué archivos vas a tocar, y
   publícalo como comentario en la tarea de Paperclip.
2. **Test primero:** escribe o ajusta los tests que expresan los criterios de aceptación.
   Córrelos y confirma que **fallan** por la razón correcta.
3. **Implementar** el mínimo código para que pasen. Nada fuera del alcance de la tarea.
4. **Verificar:** corre los comandos de la sección 4 hasta que todo esté en verde.
5. **Revisar el diff:** `git diff --stat main...HEAD` y `git diff`; quita lo que no pidió
   la tarea.
6. **Commit** local con mensaje convencional (`feat(core): …`). Agrega archivos **por
   nombre** (`git add <archivo>`); prohibido `git add -A`, `git add .` o `git commit -a`.
7. **Informe** con el formato de la sección 9, como comentario final en la tarea.
   Deja la tarea **en revisión**, no en "Done": la cierra el humano tras verificar.

## 4. Comandos (los únicos válidos)
- Todo: `corepack pnpm verify` (typecheck + lint + test). **Es la puerta obligatoria.**
- Un paquete: `corepack pnpm --filter @social-pilot/<core|adapters|mcp-server> test`
- Un test: `corepack pnpm --filter @social-pilot/core test -- <patrón>`
- Build: `corepack pnpm build`
- CLI humano de aprobaciones: `corepack pnpm run approve …` (**tú no lo usas**; es para el humano).

## 5. Definición de terminado (todo debe cumplirse)
- [ ] Cada criterio de aceptación tiene al menos un test, y ese test pasa.
- [ ] `corepack pnpm verify` termina con código 0 (pega el resumen).
- [ ] Sin `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable` ni `.skip`/`.only` nuevos.
- [ ] No se borró ni se debilitó ningún test existente para que pase.
- [ ] El diff solo toca los archivos que pide la tarea.
- [ ] Sin `console.log` de depuración ni TODOs nuevos sin explicación.

## 6. Reglas del proyecto (invariantes, no se negocian)
- **La aprobación humana ocurre fuera del modelo.** Ninguna herramienta MCP recibe
  `confirm`, `approved` ni nada equivalente. Solo `execute_approved(id)` ejecuta, y solo
  si el estado es `approved`, el hash coincide, no expiró y no se usó antes.
- **Nunca simules un éxito.** Lo no implementado lanza `NotImplementedError`.
- **Tests deterministas y sin red:** reloj inyectado, HTTP mockeado (msw/nock), directorios
  temporales. Prohibido llamar a linkedin.com, api.linkedin.com o cualquier host real.
- **Secretos:** nunca en código, tests, logs, fixtures ni commits. Usa variables de entorno
  y valores falsos obvios (`test-token`). La auditoría redacta tokens y cookies.
- **Fase B (automatización por navegador) está prohibida.** No implementes ni actives
  `BrowserAdapter`. Lo mismo para librerías no oficiales de cualquier red.
- Los cupos se miden por **día local** (zona configurable) y se descuentan solo si la
  ejecución tuvo éxito. La escritura de archivos de estado es **atómica**.
- Lógica pura en `packages/core` (sin red). I/O externo solo en `packages/adapters`.

## 7. Prohibido
- `git push`, cambiar remotes, reescribir historial (`rebase -i`, `reset --hard`, `push -f`).
- `curl`, `wget`, `sudo`, `rm -rf`, `pkill`/`killall`, instalar paquetes globales.
- Leer o escribir fuera de este repo. Leer `.env` reales o configuraciones del sistema.
- Tocar `docs/SPEC.md`, `AGENTS.md` o `skills/` salvo que la tarea lo pida.

## 8. Cuándo detenerte y preguntar
- La tarea es ambigua, contradice la SPEC o exige romper una regla de este archivo.
- Un comando falla **dos veces** por la misma causa.
- Necesitas una dependencia, un cambio de diseño o tocar otro paquete.
- Un permiso te es denegado: no busques otra forma de hacerlo.
- Para detenerte: comenta en la tarea qué pasó y qué necesitas, y márcala como
  **bloqueada**. Detenerse a tiempo es correcto; improvisar no lo es.

## 9. Formato del informe final
```
TAREA: <id y título>
ESTADO: HECHO | FALLÓ | BLOQUEADO
CAMBIOS: <archivos tocados, una línea cada uno>
TESTS: <tests nuevos o modificados, y qué criterio cubre cada uno>
RAMA: agent/<id-tarea>
EVIDENCIA (líneas copiadas de la salida, no resúmenes):
  $ corepack pnpm verify  → <línea "Tests N passed (N)"> · exit <código>
  $ <cada comando de los criterios de aceptación> → <líneas relevantes>
  $ git diff --stat main...HEAD → <salida completa>
COMMIT: <hash corto y mensaje>
DUDAS / RIESGOS: <o "ninguno">
```

## 10. Lecciones
Si el humano corrige un error tuyo, propón **una** línea nueva para `LECCIONES.md`
(fecha · error · regla · dónde se aplica). No la agregues sin aprobación.
