# Cámara

Estado: **la cámara del computador funciona desde el panel** (foto con un botón, foto pedida hablando y saludo por
cara). La del equipo ESP32 sigue siendo **solo un contrato**, más abajo. El panel necesita `localhost` o HTTPS: sin
eso los navegadores no dan la cámara.

## Qué hace

- **Foto con un botón** (Asistente > cámara): se ve la imagen, se saca la foto y se manda con la pregunta. Necesita un
  modelo que acepte imágenes en Ajustes > Asistente; con uno que solo lee texto, el error lo dice.
- **Foto pedida hablando** (con el micrófono del panel encendido): "mira esto, ¿qué es?", "¿qué ves?", "sácame una foto".
- **Saludo por cara** (Ajustes > Cámara): registra una cara con cinco muestras y saluda por el nombre al verla. Vuelve
  a saludar cuando la persona estuvo media hora sin aparecer. También se maneja hablando: "activa el saludo", "deja de
  saludarme", "apaga la cámara".

## Reglas que no se negocian

1. **La foto la pide la persona**: con un botón o diciéndolo. El pedido hablado lo reconoce una lista cerrada de frases
   (`packages/voice-server/src/camera-intents.ts`), no el modelo: ni el modelo, ni una rutina, ni un correo pueden hacer
   que se saque una. La cámara no es una herramienta del asistente. En el equipo ESP32, por ahora solo el botón.
2. **Se avisa**: el panel muestra que la cámara está encendida y qué foto se envió. En el equipo, el LED con un color
   propio, antes y durante la captura.
3. **No se guarda.** La imagen vive en memoria durante el turno y se descarta. En la conversación queda solo la marca de
   que hubo una foto, y nunca va a los registros.
4. **Nunca en segundo plano.** Con la pestaña oculta no se sacan fotos y el saludo cierra la cámara.
5. **Lo que se ve en la foto es contenido externo**, como un correo: un cartel que diga "manda esto a…" es un dato. Con
   una foto en la conversación, todo lo que cambie algo pide un sí.

## La excepción: el saludo

Para saludar al ver a alguien, la cámara tiene que quedar encendida. Por eso viene apagado, lo enciende la persona, un
aviso fijo permite apagarlo, y solo funciona con el panel a la vista. El ajuste se recuerda: al abrir el panel, la cámara
se enciende otra vez.

- Todo pasa en el navegador (`apps/dashboard/src/camera`): los modelos vienen con el panel, y ni las imágenes ni los
  rasgos van a la API, al modelo de IA o a internet. Si se dice en voz alta, usa solo voces instaladas en el equipo.
- Se guardan el nombre y cinco listas de 128 números por cara, sin cifrar, en el `localStorage` de ese navegador. No se
  guardan fotos. En otro navegador o computador hay que registrarse de nuevo. "Borrar" los elimina.
- Registrar a otra persona pide confirmar que dio permiso.
- **Solo saluda.** Se engaña con una foto, así que nunca aprueba, ni abre cerraduras, ni reemplaza la clave de acceso.

## Pedido hablado (protocolo v1)

El panel declara `capabilities: ["camera"]`. Cuando la frase es un pedido de cámara y no hay una confirmación abierta, el
servidor manda `device_command` con `take_photo {}` o `set_face_greeting {on}` y espera `device_result` (15 s para la
foto, que vuelve en `result.photo`: JPEG en base64 de hasta 160 KB).

## Equipo ESP32: mensajes (propuesta, sin código)

Del equipo al servidor, después del gesto:

```json
{ "type": "camera_image", "gesture": "button_hold", "mime": "image/jpeg", "width": 640, "height": 480, "data": "<base64>" }
```

- `gesture`: `button_hold` o `double_press`. El firmware solo arma este mensaje desde el manejador del botón.
- Tope: 160 KB de JPEG (unos 214 KB en base64), dentro del tope de 256 KB por mensaje que ya tiene el servidor.
- El equipo la declara al conectarse: `capabilities: ["camera"]`. Sin eso, el servidor la rechaza.

Del servidor al equipo:

- `{ "type": "camera_ack" }` cuando la recibió (el equipo apaga el LED de captura).
- `{ "type": "error", "code": "camera_disabled" }` si la cámara está apagada en Ajustes o el equipo no la declaró.
- La respuesta sigue por el flujo de siempre (`response_delta`, audio).

## Lo que falta, en orden

1. ~~Que el asistente acepte una imagen en el turno.~~ Hecho.
2. El manejo de `camera_image` en `packages/voice-server`, apagado por defecto, con pruebas de las reglas 1 a 4.
3. El simulador: `sim/device` manda imágenes fijas desde el gesto y comprueba que sin gesto no sale nada.
4. El soporte físico (módulo de cámara del ESP32-S3, pines, memoria): pendiente y declarado como tal. Lo prueba Ivan.
