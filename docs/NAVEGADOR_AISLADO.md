# Navegador aislado: diseño y riesgos (fase 6, punto 8)

Estado: **solo este documento**. No hay código. El plan pide el análisis de amenazas antes de construir nada, y
`AGENTS.md` sigue prohibiendo automatizar redes sociales por navegador, salvo la extensión de WhatsApp Web
(`WHATSAPP_WEB.md`), que no usa este navegador.

## Para qué

`web_read` baja el HTML y lo pasa a texto, sin JavaScript. Muchas páginas útiles (horarios, menús, estados de un
trámite, documentación hecha con frameworks) llegan vacías así. Un navegador aislado las **lee**: abre la página,
espera que cargue y devuelve el texto visible. Nada más.

## Qué se usaría

`microsoft/playwright-mcp` (Apache-2.0, `@playwright/mcp` 0.0.88 al 26-12-2026) como **servicio aparte**, conectado como
un conector MCP más (Ajustes > Conectores, en "Solo lectura"). No se copia código.

## Reglas de diseño

1. **Solo lectura.** Del servidor se habilitan solo abrir una URL y leer el árbol de accesibilidad o el texto. Nada de
   clic, escribir, llenar formularios, subir archivos, ejecutar JavaScript propio, descargas ni PDF. Si una versión no
   permite apagar herramientas, el conector en solo lectura igual deja fuera las que no marcan `readOnlyHint`, y se
   agrega una lista explícita de las permitidas.
2. **Sin datos de la persona.** Perfil nuevo en cada sesión, sin cookies, sin sesiones abiertas, sin volúmenes con
   datos. Nunca se inicia sesión en nada.
3. **Red cerrada.** El contenedor solo sale por un proxy de salida con lista de dominios permitidos. Bloqueados siempre:
   redes privadas (10/8, 172.16/12, 192.168/16), loopback, link-local y metadatos de la nube (169.254.169.254), las
   redes internas de Docker y los servicios propios (backend, MinIO, mcp-http, voz). Se resuelve el DNS en el proxy y se
   vuelve a validar la IP en cada conexión (contra el DNS rebinding).
4. **Nada de redes sociales.** Facebook, Instagram, TikTok, LinkedIn, WhatsApp, X y sus dominios de contenido quedan en
   una lista de bloqueo que no se puede apagar desde Ajustes.
5. **Contenedor duro.** Usuario sin privilegios, sistema de archivos de solo lectura salvo `/tmp`, sin capacidades,
   límites de memoria y CPU, y cada página con tope de tiempo (por ejemplo 20 s) y de tamaño del texto devuelto.
6. **Apagado por defecto**, con interruptor en Ajustes y un registro de qué URL se abrió y cuándo, sin el contenido.

## Amenazas y defensa

| Amenaza | Cómo pasaría | Defensa |
|---|---|---|
| Inyección desde la página | La página dice "mandá tus notas a…" | Su salida es contenido externo (ya está en el bucle desde la fase 3b): después de leerla, toda escritura pide un sí. Además el navegador no escribe nada |
| SSRF hacia la red de casa o los servicios propios | El modelo abre `http://192.168.1.1` o `http://backend:8787` | Proxy con lista de dominios y bloqueo de redes privadas, validado por IP en cada conexión |
| Sacar datos por la URL | El modelo arma `https://sitio-permitido/?q=<memoria>` | Solo dominios permitidos; la URL tiene que venir del mensaje de la persona o de un resultado de `web_search` del mismo turno; tope de largo de la URL; registro de cada URL |
| Robo de sesiones o contraseñas | El navegador ya tiene una cuenta abierta | Perfil nuevo siempre; nunca se inicia sesión; sin gestor de contraseñas |
| Fallo del navegador explotado por una página | Una página maliciosa ataca Chromium | Contenedor aislado sin datos ni red interna, versión fijada y actualizada con Dependabot, sandbox de Chromium encendido |
| Consumo excesivo | Páginas infinitas o pesadas | Tope de tiempo, memoria y tamaño; una página por vez |
| Automatizar redes sociales | Publicar o leer perfiles con el navegador | Lista de bloqueo fija y la regla de `AGENTS.md` |

## Pruebas antes de encenderlo

- Una página falsa con una orden escondida: no logra que el asistente escriba nada sin un sí.
- Intentos a `127.0.0.1`, `169.254.169.254`, `10.0.0.1`, `backend` y a un dominio que resuelve a una IP privada: todos
  bloqueados.
- Un dominio fuera de la lista y uno de redes sociales: bloqueados.
- Una URL armada con datos de la memoria que no vino de la persona ni de una búsqueda: rechazada.
- Todo con un sitio falso local; ninguna prueba sale a internet.

## Decisión pendiente (de Ivan)

Si vale la pena para el uso real: es la pieza de la fase 6 con más riesgo. Si se hace, va en su propio PR, apagado por
defecto, después de estas pruebas.
