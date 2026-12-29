# Seguridad

Si descubres una vulnerabilidad de seguridad, **NO abras un issue público**. En su lugar, envíame un reporte por email o a través de GitHub Security Advisories.

## Qué incluir en el reporte

1. Descripción del problema y su alcance.
2. Pasos para reproducir (mínimos necesarios).
3. Impacto potencial.
4. Cualquier informe técnico relevante (logs, capturas, código).

## Qué esperar

- Response inicial en 48 horas.
- Actualización de progreso en una semana.
- Cualquier corrección será atribuida (a menos que solicites lo contrario).

## Exclusiones

- Errores de red o caídas de API de terceros.
- Errores de usuario o de configuración.
- Errores de compatibilidad de Node.js o TypeScript.
- Solicitudes de documentación o mejoras.

## Límites

No se consideran problemas de seguridad:
- Problemas de rate limiting o cuotas de terceros.
- Errores de manejo de tokens de OAuth que resulten en expiración.
- Errores de parsing de JSON o respuestas inesperadas de APIs.
## Defensas que ya trae

Cada una tiene su prueba; si la rompés, `corepack pnpm verify` falla.

- **Tokens.** El panel (`DASHBOARD_TOKEN`), el MCP por HTTP (`MCP_HTTP_TOKEN`) y la voz (`VOICE_AUTH_TOKEN`) usan un token que, si no lo definís, se genera al azar (32 bytes) con permisos 600. Con `NODE_ENV=production` no arrancan sin token ni con uno de menos de 16 caracteres. Se comparan en tiempo constante.
- **Pases cortos.** El navegador abre la voz con un pase firmado (HMAC-SHA256) que vence solo; un pase con partes de más o demasiado largo se rechaza. Cada pase dice para qué es (`sub`): uno para transcribir notas de voz (`voice-transcribe`) no abre una sesión de voz, ni al revés.
- **Aprobación humana.** Aprobar desde el panel, Telegram o el botón de un dispositivo exige el hash SHA-256 (o su prefijo) que la persona vio; si el contenido cambió, la decisión falla. Ninguna herramienta MCP aprueba, y `linkedin_execute_approved` no adelanta una publicación que la persona programó para más tarde.
- **SSRF.** Leer páginas (`web_read`, investigación del perfil) solo va a hosts públicos: se valida la URL, cada redirección y la IP al conectar (contra DNS rebinding). Cuentan como privadas también las IPv6 que llevan una IPv4 privada dentro (NAT64 `64:ff9b::/96`, compatibles, mapeadas y traducidas) y los rangos reservados o de documentación.
- **Conectores MCP.** La URL de un conector no puede apuntar a link-local ni a metadatos de la nube, tampoco con la IPv4 metida en una IPv6 (`[::ffff:a9fe:a9fe]`, `[64:ff9b::a9fe:a9fe]`). Al conectar se resuelve el nombre: un nombre público que apunta a la red propia se rechaza (DNS rebinding); la IP o el nombre local (`localhost`, un contenedor, `.local`) siguen sirviendo. Queda una ventana entre esa resolución y la del cliente HTTP del SDK.
- **Archivos del computador.** El servidor de `docs/ARCHIVOS.md` exige token, escucha en `127.0.0.1` y resuelve cada ruta a su lugar real: rechaza lo que cae fuera de las carpetas elegidas, lo oculto y los enlaces simbólicos. Crear no pisa, y editar o borrar guarda la versión anterior. Queda una ventana entre revisar la ruta y usarla: no protege de otro programa que ya corre con tu usuario.
- **WhatsApp Web.** El servidor de `docs/WHATSAPP_WEB.md` exige token, escucha en `127.0.0.1` y rechaza los pedidos de páginas web. La extensión solo corre en `web.whatsapp.com`, guarda la contraseña fuera del alcance de la página y no envía el contenido de los chats a ningún lado. Quien tenga ese token puede enviar mensajes en tu nombre: trátalo como una contraseña.
- **Texto de afuera.** Lo que traen `web_search`, `web_read`, `inbox_list`, `inbox_read` y las herramientas de conectores llega al modelo entre marcas con un id al azar y un aviso de que no es una orden; una marca que traiga el propio texto se neutraliza (`<<<` pasa a `‹‹‹`).
- **CSRF.** La API no usa cookies; toda ruta que cambia algo exige `application/json` (o una cabecera propia en las subidas), algo que un formulario de otra página no puede mandar sin preflight.
- **Cabeceras.** Toda respuesta de la API lleva `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` y una CSP `default-src 'none'; frame-ancestors 'none'; sandbox`.
- **Errores.** Un error inesperado responde 500 con un id de petición; el detalle queda solo en el registro, sin la query de la URL.
