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

- **Tokens.** El panel (`DASHBOARD_TOKEN`), el MCP por HTTP (`MCP_HTTP_TOKEN`) y la voz usan un token que, si no lo definís, se genera al azar (32 bytes) con permisos 600. Con `NODE_ENV=production` no arrancan sin token ni con uno de menos de 16 caracteres. Se comparan en tiempo constante.
- **Pases cortos.** El navegador abre la voz con un pase firmado (HMAC-SHA256) que vence solo; un pase con partes de más o demasiado largo se rechaza.
- **Aprobación humana.** Aprobar desde el panel, Telegram o el botón de un dispositivo exige el hash SHA-256 (o su prefijo) que la persona vio; si el contenido cambió, la decisión falla. Ninguna herramienta MCP aprueba, y `linkedin_execute_approved` no adelanta una publicación que la persona programó para más tarde.
- **SSRF.** Leer páginas (`web_read`, investigación del perfil) solo va a hosts públicos: se valida la URL, cada redirección y la IP al conectar (contra DNS rebinding). Cuentan como privadas también las IPv6 que llevan una IPv4 privada dentro (NAT64 `64:ff9b::/96`, compatibles, mapeadas y traducidas) y los rangos reservados o de documentación.
- **CSRF.** La API no usa cookies; toda ruta que cambia algo exige `application/json` (o una cabecera propia en las subidas), algo que un formulario de otra página no puede mandar sin preflight.
- **Cabeceras.** Toda respuesta de la API lleva `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` y una CSP `default-src 'none'; frame-ancestors 'none'; sandbox`.
- **Errores.** Un error inesperado responde 500 con un id de petición; el detalle queda solo en el registro, sin la query de la URL.
