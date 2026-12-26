#pragma once
/*
 * Lo que llega del servidor de voz: junta los marcos del WebSocket (un mensaje puede
 * venir en partes), interpreta el JSON del protocolo v1 y avisa con funciones.
 * No depende de ESP-IDF, solo de cJSON: en la PC corre el mismo código que en el equipo.
 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "proto.h"
#include "reminders.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    SP_VC_CONNECTED = 1,   /* hay que mandar `auth` */
    SP_VC_DISCONNECTED,
    SP_VC_AUTH_OK,
    SP_VC_AUTH_ERROR,
    SP_VC_STATE,           /* `state` trae el nuevo estado */
    SP_VC_CONFIRM_REQUIRED,
    SP_VC_ANNOUNCE,        /* aviso que el servidor va a decir; `reminder_id` si es un recordatorio */
    SP_VC_SERVER_ERROR,
    SP_VC_PENDING,         /* cola de aprobación: `pending_count`, y la más vieja en `pending_id` */
    SP_VC_PENDING_RESULT,  /* el servidor registró la decisión del botón */
    SP_VC_DEVICE_COMMAND,  /* orden de una herramienta del equipo: `cmd`, `level` y `cmd_id` para responder */
    SP_VC_REMINDERS,       /* llegó la lista de recordatorios (ya se pasó por `reminders`) */
} sp_vc_event_type_t;

typedef struct {
    sp_vc_event_type_t type;
    sp_state_t state;
    int pending_count;
    char pending_id[64];    /* vacío si no hay nada esperando */
    char pending_hash[96];
    sp_device_cmd_t cmd;
    int level;
    char cmd_id[48];
    char reminder_id[SP_REM_ID_LEN];
} sp_vc_event_t;

#define SP_RX_MAX_TEXT (16 * 1024)

/* A dónde va lo que llega. `reminders` y `log` pueden ser NULL. */
typedef struct {
    void *ctx;
    void (*event)(void *ctx, const sp_vc_event_t *event);
    /* Lista nueva de recordatorios y la hora del servidor (segundos desde 1970, 0 si no vino). */
    void (*reminders)(void *ctx, const sp_reminder_t *items, int count, int64_t server_now);
    void (*audio_begin)(void *ctx, int sample_rate);
    void (*audio_write)(void *ctx, const uint8_t *data, size_t len);
    void (*audio_stop)(void *ctx);
    void (*log)(void *ctx, bool warning, const char *message, const char *detail);
} sp_rx_handlers_t;

typedef struct {
    sp_rx_handlers_t on;
    char *text; /* mensaje de texto en armado: SP_RX_MAX_TEXT bytes */
    size_t len;
    bool overflow;
    uint8_t cont_op;                 /* tipo del último marco, para las continuaciones */
    sp_reminder_t items[SP_REM_MAX]; /* lista en armado */
} sp_rx_t;

/* `text` tiene SP_RX_MAX_TEXT bytes y vive tanto como `rx`. */
void sp_rx_init(sp_rx_t *rx, const sp_rx_handlers_t *handlers, char *text);
/* Conexión nueva: olvida lo que haya quedado a medio llegar. */
void sp_rx_reset(sp_rx_t *rx);
/* Un pedazo de un marco, como lo entrega esp_websocket_client. */
void sp_rx_frame(sp_rx_t *rx, uint8_t op_code, bool fin, size_t payload_len, size_t payload_offset, const uint8_t *data, size_t len);

#ifdef __cplusplus
}
#endif
