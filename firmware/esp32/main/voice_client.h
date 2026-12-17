#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "proto.h"
#include "reminders.h"

/*
 * Cliente del protocolo de voz v1 sobre WebSocket. El audio que llega va directo
 * al parlante; el resto se avisa a la app con eventos (desde la tarea del socket).
 */
typedef enum {
    SP_VC_CONNECTED = 1,   /* hay que mandar `auth` */
    SP_VC_DISCONNECTED,
    SP_VC_AUTH_OK,
    SP_VC_AUTH_ERROR,
    SP_VC_STATE,           /* `state` trae el nuevo estado */
    SP_VC_CONFIRM_REQUIRED,
    SP_VC_ANNOUNCE,
    SP_VC_SERVER_ERROR,
    SP_VC_PENDING,         /* cola de aprobación: `pending_count`, y la más vieja en `pending_id` */
    SP_VC_PENDING_RESULT,  /* el servidor registró la decisión del botón */
    SP_VC_DEVICE_COMMAND,  /* orden de una herramienta del equipo: `cmd`, `level` y `cmd_id` para responder */
    SP_VC_REMINDERS,       /* llegó la lista de recordatorios (ya se pasó al callback de recordatorios) */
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
} sp_vc_event_t;

typedef void (*sp_vc_cb_t)(const sp_vc_event_t *event);
/* Lista nueva de recordatorios y la hora del servidor (segundos desde 1970). Se llama
 * desde la tarea del socket: copiar rápido y volver. */
typedef void (*sp_vc_reminders_cb_t)(const sp_reminder_t *items, int count, int64_t server_now);

void sp_vc_set_reminders_cb(sp_vc_reminders_cb_t cb);

esp_err_t sp_vc_start(const char *url, sp_vc_cb_t cb);
bool sp_vc_connected(void);
esp_err_t sp_vc_send_text(const char *json, int len);
esp_err_t sp_vc_send_audio(const int16_t *pcm, size_t samples);
