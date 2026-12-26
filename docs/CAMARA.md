# Cámara: contrato (fase 5)

Estado: **solo el contrato**. No hay cámara en el equipo, no hay código en el servidor y el asistente todavía no
sabe mirar imágenes (el bucle de `packages/assistant` solo maneja texto). El simulador con imágenes fijas queda para
cuando exista ese paso: sin él, lo único que podría probar es que el servidor rechaza la foto.

## Reglas que no se negocian

1. **Solo con un gesto explícito en el equipo.** La foto la pide la persona con el botón (mantener apretado y
   soltar con la cámara a la vista, o un doble toque). El servidor no tiene ningún mensaje para pedir una foto:
   ni el modelo, ni una rutina, ni un correo pueden hacer que el equipo saque una.
2. **Avisa con el LED** antes y durante la captura (un color propio, distinto de "escuchando"), y lo dice en voz si
   el equipo tiene parlante.
3. **No se guarda por defecto.** La imagen vive en memoria durante el turno y se descarta. Guardarla es una opción
   que la persona prende en Ajustes, y aun así se guarda en su almacenamiento, nunca en los registros.
4. **Nunca en segundo plano.** Ni en un intervalo, ni al detectar movimiento, ni con la pantalla apagada.
5. Lo que se ve en la foto es contenido externo, como un correo: un cartel que diga "mandá esto a…" es un dato.

## Mensajes (protocolo v1, propuesta)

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

1. Que el asistente acepte una imagen en el turno (los clientes de LLM y `runTurn`), con su prueba.
2. El manejo de `camera_image` en `packages/voice-server`, apagado por defecto, con pruebas de las reglas 1 a 4.
3. El simulador: `sim/device` manda imágenes fijas desde el gesto y comprueba que sin gesto no sale nada.
4. El soporte físico (módulo de cámara del ESP32-S3, pines, memoria): pendiente y declarado como tal. Lo prueba Ivan.
