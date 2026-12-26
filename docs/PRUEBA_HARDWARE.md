# Prueba en el ESP32-S3 real

`corepack pnpm sim:device` prueba el protocolo, el ritmo del audio, la cola del parlante, los botones y los
recordatorios sin red con un equipo simulado. **No prueba** lo que depende del hardware: cancelación de eco, alcance
de "Hi ESP", nivel del micrófono, ruido eléctrico, calor, Wi-Fi real ni calidad del parlante. Esta guía es para eso.

Antes de empezar: firmware grabado (`firmware/esp32/README.md`, "Compilar y grabar"), el equipo agregado en
**Ajustes > Dispositivos** y `idf.py monitor` abierto para ver los registros. Anotá en cada fila si pasó.

## 1. Arranque y red

| Prueba | Pasos | Esperado | Si falla |
|---|---|---|---|
| Pines | Encendé el equipo con todo conectado. | El LED respira en violeta (sin configurar) o queda azul tenue. | Revisá la tabla de pines del README; en DevKitC-1 v1.1 el LED es el GPIO 38. Cambialo en `menuconfig`. |
| Portal | Conectate a `SocialPilot-XXXX` y abrí `http://192.168.4.1`. | Aparece el formulario; al guardar reinicia y queda azul tenue. | Con `SP_PORTAL_PASSWORD`, que el celular pida la clave. |
| Reconexión | Apagá el router 30 s y prendelo. Después reiniciá el servidor de voz. | LED rojo respirando mientras no hay red; vuelve solo a azul tenue en menos de 15 s. | Mirá en el monitor si el Wi-Fi reconecta y si el WebSocket reintenta. |
| Token revocado | Borrá el equipo en el dashboard. | LED rojo fijo; reintenta una vez por minuto, no en bucle. | — |
| `wss://` | Configurá el servidor detrás de HTTPS y hablá 5 minutos, interrumpiendo seguido. | Sin cortes ni reinicios. | Si se corta, apagá `CONFIG_ESP_WS_CLIENT_SEPARATE_TX_LOCK` y avisá: es el punto que la simulación no cubre. |

## 2. Audio

| Prueba | Pasos | Esperado | Si falla |
|---|---|---|---|
| Palabra de activación | Decí "Hi ESP" a 1 y a 2 metros, 10 veces cada una. Después dejá la tele prendida 10 minutos. | Despierta 8 de 10 veces o más; no se dispara sola. | Acercá el micrófono o subí `SP_MIC_SHIFT`. "Hi ESP" es el modelo de ESP-SR; uno propio queda para la fase 5. |
| Nivel del micrófono | Pedí "anotá comprar pan" con voz normal a 1 metro. | La transcripción en el dashboard es correcta. | Si no entiende, subí `SP_MIC_SHIFT`; si satura (texto raro con voz fuerte), bajalo. |
| Respuesta larga | Pedí un cuento de un minuto. | Suena entero, sin cortes ni aceleraciones. | Con Wi-Fi flojo, subí `VOICE_PLAYBACK_LEAD_MS` en el servidor (400 por defecto). En el monitor no debe aparecer "Cola del parlante llena". |
| Interrumpir | Pedí una respuesta de unos 20 s y hablá encima al principio, a la mitad y en la última palabra. | Se calla en menos de medio segundo, entiende lo que dijiste y no repite un resto de la respuesta vieja. | Si no se calla, el eco tapa tu voz: separá micrófono y parlante, o bajá el volumen. |
| Eco | Con el volumen alto, dejá que responda sin hablar. | No se interrumpe solo ni responde a su propia voz. | Igual que arriba. Es lo principal que la simulación no puede probar. |
| Cambio de frecuencia | Hacé sonar un recordatorio y justo después pedí algo. | La campana (16 kHz) y la voz (22 050 Hz) no suenan aceleradas ni con un clic fuerte. | — |
| Volumen por voz | "Bajá el volumen a 30", después reiniciá el equipo. | Baja, y sigue en 30 después de reiniciar. | — |

## 3. Botones y aprobaciones

| Prueba | Pasos | Esperado | Si falla |
|---|---|---|---|
| Confirmar | Pedí algo que necesite permiso; apretá Aprobar. Repetí con Rechazar. | LED magenta mientras espera; hace o descarta lo pedido. | — |
| Aprobar de la cola | Creá un borrador de publicación (con la red simulada o una cuenta de prueba). Esperá que el equipo lo diga y mantené Aprobar. | Dice la acción completa antes de dejar decidir, la ejecuta una vez y dice el resultado. | Si apretás antes de que termine la frase, tiene que volver a decirla sin aprobar. |
| Doble pulsación | Mantené Aprobar dos veces seguidas. | Una sola publicación en la auditoría. | — |

## 4. Recordatorios sin red y pantalla

| Prueba | Pasos | Esperado | Si falla |
|---|---|---|---|
| Sin red | Creá un recordatorio para dentro de 2 minutos y apagá el router. | A la hora suena el tono, LED amarillo y campanita en la pantalla. Aprobar o Rechazar lo apaga. | Si no suena, el equipo no tenía hora: necesita conectarse una vez antes. |
| Al volver | Prendé el router. | El asistente dice una vez qué sonó mientras no había red; al reconectar de nuevo no lo repite. | — |
| Pantalla | Compilá con `sdkconfig.display` y recorré los estados. | La cara cambia con cada estado y parpadea. | Revisá SDA 8, SCL 9 y la dirección 0x3C; sin pantalla, el equipo sigue con los LEDs. |

## 5. Uso prolongado

| Prueba | Pasos | Esperado | Si falla |
|---|---|---|---|
| Memoria | Una hora de uso normal con el monitor abierto. | Sin reinicios ni avisos de memoria. | Copiá el registro del reinicio y abrí un issue. |
| Calor | Una hora con respuestas largas. | El módulo y el amplificador se pueden tocar. | Bajá el volumen o mejorá la ventilación del gabinete. |
| OTA | Publicá un manifiesto con una versión mayor. | Actualiza, reinicia y confirma; si se corta, vuelve a la anterior. | Con `sdkconfig.signed`, una imagen sin firmar tiene que rechazarse. |
| Cifrado | Solo en un equipo de repuesto y en modo development, siguiendo `firmware/esp32/SEGURIDAD.md`. | Arranca y conserva la configuración. | Es irreversible: no lo hagas en el equipo principal. |
