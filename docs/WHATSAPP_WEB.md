# Enviar desde tu WhatsApp Web

> **WhatsApp no permite automatizar cuentas personales y puede bloquear tu número**, sin aviso y a veces para siempre.
> Viene apagado: solo funciona si instalas las dos piezas de esta guía. La forma segura es el botón **Abrir en
> WhatsApp**, que no necesita nada de esto.

Con una pestaña de WhatsApp Web abierta, le pides al asistente "escríbele a Juan que llego tarde" y te pregunta si lo
envía por ahí. Al tocar **Sí, enviar**, abre el chat, comprueba que el texto sea el aprobado y lo envía. Si la pestaña
está cerrada, deja el mensaje listo con el botón de siempre.

## Ponerlo en marcha

Necesitas Node.js 24 o más nuevo, este repositorio en el computador donde usas WhatsApp Web, y Chrome, Edge u otro
navegador basado en Chromium. Sirve igual en Windows y en Linux.

1. En una terminal, y déjala abierta:

   ```bash
   corepack pnpm install
   corepack pnpm start:whatsapp
   ```

2. En otra, muestra la contraseña: `corepack pnpm start:whatsapp --show-token`.
3. En `chrome://extensions`, activa **Modo de desarrollador**, toca **Cargar descomprimida** y elige la carpeta
   `apps/whatsapp-extension`. En la página que se abre, pega la contraseña y toca **Guardar y probar**.
4. Abre o recarga [WhatsApp Web](https://web.whatsapp.com).
5. En **Ajustes > Conectores** de Social Pilot agrega uno con nombre `WhatsApp Web`, la misma contraseña como token y esta
   dirección:

| Dónde corre Social Pilot | Dirección |
|--------------------------|-----------|
| Docker Desktop (Windows, Mac o Linux) | `http://host.docker.internal:8792/mcp` |
| Sin Docker, en el mismo computador | `http://127.0.0.1:8792/mcp` |
| Docker Engine en Linux | `http://host.docker.internal:8792/mcp`, arrancando con `WHATSAPP_WEB_HOST=172.17.0.1` y poniendo `http://172.17.0.1:8792` en la extensión |

Para probarlo sin molestar a nadie, pídele que te escriba a tu propio número.

## Qué hace y qué no

- Un mensaje a la vez, a un número, con tu sí para ese destinatario y ese texto. Aunque en Ajustes elijas *La usa sola*,
  siempre pregunta. Una rutina puede proponer un mensaje, nunca enviarlo.
- El sí es un botón: en el chat, en Hoy, en Telegram o en el equipo de voz. Por voz puedes pedir el mensaje, pero un "sí"
  hablado no lo envía.
- No lee tus chats ni tus contactos. Mira el cuadro donde se escribe y si tu mensaje apareció en el chat.
- Recarga la pestaña para abrir el chat. Si tienes un mensaje a medio escribir, no lo toca y te avisa.
- Solo texto, hasta 1500 caracteres.

## Si algo falla

- **"No se envió"**: seguro que no salió. Puedes pedirlo de nuevo.
- **"No sé si salió"**: se presionó enviar y no se vio el mensaje. Mira el chat antes de repetirlo; no se reintenta solo.
- **"No encontré el botón de enviar"**: WhatsApp cambió su página. Los selectores están en `apps/whatsapp-extension/page.js`.

## Quitarlo

Borra el conector en Ajustes, quita la extensión y cierra la terminal.

## Variables

| Variable | Default | Para qué |
|----------|---------|----------|
| `WHATSAPP_WEB_PORT` | `8792` | Puerto |
| `WHATSAPP_WEB_HOST` | `127.0.0.1` | Dirección donde escucha. No uses `0.0.0.0` |
| `WHATSAPP_WEB_TOKEN` | se genera | Contraseña propia, de 16 caracteres o más |
| `WHATSAPP_WEB_STATE_DIR` | `~/.social-pilot-whatsapp` | Dónde guarda la contraseña |
