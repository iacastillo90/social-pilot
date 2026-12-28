#pragma once
/* Medidas que comparten el equipo y su doble en la PC (test/host/fake_device.c), para que no se separen. */

/* ~12 s a 22050 Hz, en PSRAM. El servidor adelanta ~0,4 s; el resto es para uno viejo, que manda la
 * respuesta entera de golpe. Si aun así no entra, se pierde el final: nunca se espera. */
#define SP_PLAY_BUFFER_BYTES (512 * 1024)
#define SP_SPEAKER_CHUNK 1024
#define SP_SPEAKER_IDLE_MS 30
#define SP_DMA_DESCS 6
#define SP_DMA_FRAMES 240 /* 6 × 240 muestras: ~65 ms a 22050 Hz ya entregados al I2S */

#define SP_EVENT_QUEUE 16
#define SP_TICK_MS 100 /* la tarea principal despierta al menos cada tanto */

#define SP_RECONNECT_MS 3000
#define SP_RECONNECT_REJECTED_MS 60000 /* token rechazado: insistir cada 3 s no lo arregla */
#define SP_WS_PING_S 15
/* Si el Wi-Fi se corta sin avisar, la conexión sigue "abierta" hasta que falta un pong: por defecto, 120 s. */
#define SP_WS_PONG_TIMEOUT_S 20
/* esp_websocket_client 1.9.0 corta la conexión si un envío no entra a tiempo. Los mensajes y el micrófono (2 s, en
 * PSRAM) pasan por colas con una tarea propia: un atasco corto de la red no pierde nada ni frena al equipo. */
#define SP_TX_TIMEOUT_MS 5000
#define SP_TEXT_QUEUE 8
#define SP_MIC_QUEUE_BYTES (64 * 1024)
