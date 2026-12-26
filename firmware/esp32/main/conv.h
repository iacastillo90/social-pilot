#pragma once
/*
 * Máquina de estados de la conversación: botones, mensajes del servidor y qué
 * muestran los LEDs. Lógica pura, sin ESP-IDF: `app_main.c` le da el hardware
 * por `sp_conv_io_t` y las pruebas en la PC (test/host) le dan dobles.
 *
 * Reglas (las mismas de firmware/esp32/README.md):
 * - Aprobar corto abre una conversación, o aprueba lo que el asistente pidió.
 * - Rechazar corto rechaza ese pedido, o corta lo que esté diciendo.
 * - Rechazar largo cancela y cierra la conversación.
 * - Aprobar o Rechazar largos, con la conversación cerrada y algo en la cola,
 *   deciden esa acción. Nunca con la conversación abierta, para no confundirse.
 * - Un apretón corto con un recordatorio sonando solo lo apaga.
 * - Tras `followup_us` sin actividad, la conversación se cierra sola.
 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "proto.h"
#include "ui_types.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    void *ctx;
    /* Manda un mensaje de texto al servidor; false si no salió. */
    bool (*send_text)(void *ctx, const char *buf, int len);
    /* Abre o cierra el envío del micrófono. */
    void (*set_streaming)(void *ctx, bool on);
    /* Corta lo que suena en el parlante. */
    void (*play_stop)(void *ctx);
    bool (*playing)(void *ctx);
    /* Última vez que el detector local oyó voz, en µs. */
    int64_t (*last_speech_us)(void *ctx);
    int64_t (*now_us)(void *ctx);
    /* Opcional: una línea para el registro. */
    void (*log)(void *ctx, const char *msg);
} sp_conv_io_t;

typedef struct {
    sp_conv_io_t io;
    int64_t followup_us;
    bool authed;
    bool auth_failed;
    bool active;          /* conversación abierta: el micrófono transmite */
    bool confirm_pending; /* el asistente espera Aprobar o Rechazar */
    bool reminder_alert;  /* sonó un recordatorio sin conexión y nadie lo apagó */
    sp_state_t server_state;
    char pending_id[64];  /* acción de la cola que el botón decide (vacío: ninguna) */
    char pending_hash[96];
    int64_t last_activity_us;
} sp_conv_t;

typedef enum {
    SP_CONV_OK = 0,
    /* Configurar largo: hay que borrar la configuración y reiniciar (lo hace app_main). */
    SP_CONV_RESET_SETUP,
} sp_conv_result_t;

void sp_conv_init(sp_conv_t *c, const sp_conv_io_t *io, int64_t followup_us);

/* Palabra de activación o Aprobar: abre la conversación. */
void sp_conv_start(sp_conv_t *c);
/* Cierra la conversación (manda `audio_end`). */
void sp_conv_end(sp_conv_t *c);
sp_conv_result_t sp_conv_button(sp_conv_t *c, sp_button_event_t button);

void sp_conv_auth_ok(sp_conv_t *c);
void sp_conv_auth_error(sp_conv_t *c);
void sp_conv_disconnected(sp_conv_t *c);
void sp_conv_state(sp_conv_t *c, sp_state_t state);
void sp_conv_confirm_required(sp_conv_t *c);
/* Algo que cuenta como actividad (un aviso del servidor). */
void sp_conv_touch(sp_conv_t *c);
void sp_conv_pending(sp_conv_t *c, const char *id, const char *payload_hash);
void sp_conv_set_alert(sp_conv_t *c, bool on);

/* Cierra la conversación si pasó `followup_us` sin actividad. true si la cerró. */
bool sp_conv_tick(sp_conv_t *c);
/* Qué deben mostrar los LEDs ahora. */
sp_ui_mode_t sp_conv_ui(sp_conv_t *c);

#ifdef __cplusplus
}
#endif
