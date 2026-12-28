#pragma once
/*
 * Máquina de estados del equipo: conversación, aprobaciones, órdenes del servidor y
 * recordatorios. Todo lo que toca el hardware pasa por `sp_app_ports_t`, así que en la PC
 * corre este mismo código (test/host y sim/device) con dobles de audio, red, NVS y reloj.
 *
 * Todo se llama desde la tarea principal, salvo `sp_app_on_reminders`, que llega desde
 * la del socket: los recordatorios van protegidos con `lock`.
 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "proto.h"
#include "reminders.h"
#include "ui_model.h"
#include "voice_rx.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    void *ctx;
    int64_t (*now_us)(void *ctx);  /* desde que encendió */
    int64_t (*wall_s)(void *ctx);  /* segundos desde 1970 (sin sentido hasta ponerlo en hora) */
    void (*set_wall)(void *ctx, int64_t seconds);
    void (*lock)(void *ctx, bool take);
    void (*log)(void *ctx, bool warning, const char *message);

    bool (*send_text)(void *ctx, const char *json, int len);
    /* Hay red. La conexión con el servidor puede tardar en darse por perdida después de quedarse sin ella. */
    bool (*link_up)(void *ctx);
    int (*rssi)(void *ctx); /* dBm; 0 si no se sabe */

    void (*set_streaming)(void *ctx, bool on);
    bool (*playing)(void *ctx);
    void (*play_stop)(void *ctx);
    void (*chime)(void *ctx);
    int64_t (*last_speech_us)(void *ctx);
    void (*set_volume)(void *ctx, int level);
    int (*volume)(void *ctx);

    void (*show)(void *ctx, sp_ui_mode_t mode);
    void (*set_bell)(void *ctx, bool on);
    void (*set_brightness)(void *ctx, int level);
    int (*brightness)(void *ctx);
    bool (*has_display)(void *ctx);

    void (*save_prefs)(void *ctx, int volume, int brightness);
    bool (*save_reminders)(void *ctx, const sp_reminders_t *reminders);
    void (*version_ok)(void *ctx);     /* esta versión llegó a conectarse: no hay que volver atrás */
    void (*factory_reset)(void *ctx);  /* borra la configuración y reinicia en el portal */
} sp_app_ports_t;

typedef struct {
    const char *token;
    const char *device_id;
    const char *firmware;
    int followup_ms; /* silencio que cierra la conversación */
} sp_app_config_t;

typedef struct {
    sp_app_ports_t io;
    sp_app_config_t cfg;
    bool authed;
    bool auth_failed;
    bool active; /* conversación abierta: el micrófono transmite */
    bool confirm_pending;
    sp_state_t server_state;
    char pending_id[64]; /* acción de la cola que el botón aprueba (vacío: ninguna) */
    char pending_hash[96];
    int64_t last_activity_us;
    bool reminder_alert; /* sonó un recordatorio sin conexión y nadie lo vio todavía */
    int64_t reminder_alert_us;
    int64_t last_check_us;
    char telling[SP_REM_ID_LEN]; /* recordatorio que el servidor está diciendo (vacío: ninguno) */
    sp_reminders_t reminders;      /* con `lock` */
    volatile bool reminders_dirty; /* hay cambios sin guardar */
    sp_reminders_t to_save;        /* copia que se guarda sin retener `lock` */
    char fired_ids[SP_REM_MAX][SP_REM_ID_LEN];
    char auth[2048];
} sp_app_t;

/* `reminders` es lo guardado en NVS. */
void sp_app_init(sp_app_t *app, const sp_app_ports_t *ports, const sp_app_config_t *cfg, const sp_reminders_t *reminders);
void sp_app_on_wake(sp_app_t *app);
void sp_app_on_button(sp_app_t *app, sp_button_event_t button);
void sp_app_on_voice(sp_app_t *app, const sp_vc_event_t *event);
/* Lista nueva del servidor (desde la tarea del socket); también pone el reloj en hora. */
void sp_app_on_reminders(sp_app_t *app, const sp_reminder_t *items, int count, int64_t server_now);
/* Después de cada evento y al menos cada 100 ms. */
void sp_app_tick(sp_app_t *app);

#ifdef __cplusplus
}
#endif
