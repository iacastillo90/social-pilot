#include "app_logic.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define REMINDER_MAX_LATE_S (30 * 60) /* más atrasado que esto (equipo apagado) no suena */
#define REMINDER_ALERT_MS (60 * 1000)

#define IO(app, fn, ...) ((app)->io.fn((app)->io.ctx, ##__VA_ARGS__))

static void info(sp_app_t *a, const char *message)
{
    IO(a, log, false, message);
}

/* Con sesión pero sin red, la sesión todavía no se dio por perdida: tampoco sirve. */
static bool online(sp_app_t *a)
{
    return a->authed && IO(a, link_up);
}

static bool send_simple(sp_app_t *a, const char *type)
{
    char buf[64];
    const int n = sp_build_simple(buf, sizeof buf, type);
    return n > 0 && IO(a, send_text, buf, n);
}

static void touch(sp_app_t *a)
{
    a->last_activity_us = IO(a, now_us);
}

static sp_ui_mode_t mode(sp_app_t *a)
{
    if (a->auth_failed) return SP_UI_ERROR;
    if (a->reminder_alert && !a->active) return SP_UI_REMINDER;
    if (!online(a)) return SP_UI_OFFLINE;
    if (a->confirm_pending) return SP_UI_CONFIRM;
    if (IO(a, playing) || a->server_state == SP_STATE_SPEAKING) return SP_UI_SPEAKING;
    if (a->server_state == SP_STATE_THINKING) return SP_UI_THINKING;
    if (a->active) return SP_UI_LISTENING;
    return a->pending_id[0] ? SP_UI_PENDING : SP_UI_IDLE;
}

static void start_conversation(sp_app_t *a)
{
    if (!online(a) || a->active) return;
    char buf[96];
    send_simple(a, "wake_word_detected");
    const int n = sp_build_audio_start(buf, sizeof buf, SP_MIC_SAMPLE_RATE, true);
    if (n <= 0 || !IO(a, send_text, buf, n)) return;
    a->active = true;
    IO(a, set_streaming, true);
    touch(a);
    info(a, "Escuchando");
}

static void end_conversation(sp_app_t *a)
{
    if (!a->active) return;
    IO(a, set_streaming, false);
    a->active = false;
    send_simple(a, "audio_end");
    info(a, "Fin de la conversación");
}

static void send_confirm(sp_app_t *a, bool approve)
{
    char buf[64];
    const int n = sp_build_confirm(buf, sizeof buf, approve);
    if (n > 0 && IO(a, send_text, buf, n)) {
        a->confirm_pending = false;
        touch(a);
    }
}

/* Solo con la conversación cerrada: así un apretón largo nunca se confunde con otra cosa. */
static bool can_decide_pending(sp_app_t *a)
{
    return online(a) && a->pending_id[0] && !a->active && !a->confirm_pending;
}

static void decide_pending(sp_app_t *a, bool approve)
{
    char buf[256];
    const int n = sp_build_decide_pending(buf, sizeof buf, a->pending_id, approve, a->pending_hash);
    if (n > 0 && IO(a, send_text, buf, n)) {
        info(a, approve ? "Apruebo la acción de la cola" : "Rechazo la acción de la cola");
        IO(a, play_stop);
        a->pending_id[0] = '\0'; /* el servidor manda el próximo estado de la cola */
    }
}

static void send_auth(sp_app_t *a)
{
    const char *caps[4];
    size_t ncaps = 0;
    caps[ncaps++] = "volume";
    caps[ncaps++] = "brightness";
    caps[ncaps++] = "offline_reminders";
    if (IO(a, has_display)) caps[ncaps++] = "display";

    const char *fired[SP_REM_MAX];
    IO(a, lock, true);
    const int nfired = sp_rem_fired(&a->reminders, fired, SP_REM_MAX);
    for (int i = 0; i < nfired; i++) {
        memcpy(a->fired_ids[i], fired[i], sizeof a->fired_ids[i]);
        fired[i] = a->fired_ids[i];
    }
    IO(a, lock, false);

    const int n = sp_build_auth_ex(a->auth, sizeof a->auth, a->cfg.token, a->cfg.device_id, a->cfg.firmware, caps, ncaps, fired,
                                   (size_t)nfired);
    if (n > 0) IO(a, send_text, a->auth, n);
}

void sp_app_on_reminders(sp_app_t *a, const sp_reminder_t *items, int count, int64_t server_now)
{
    if (sp_clock_valid(server_now) && llabs((long long)(IO(a, wall_s) - server_now)) > 2) {
        IO(a, set_wall, server_now);
        info(a, "Reloj en hora con el servidor");
    }
    IO(a, lock, true);
    sp_rem_replace(&a->reminders, items, count, IO(a, wall_s));
    IO(a, lock, false);
    a->reminders_dirty = true;
}

static void save_reminders(sp_app_t *a)
{
    if (!a->reminders_dirty) return;
    a->reminders_dirty = false;
    IO(a, lock, true);
    a->to_save = a->reminders;
    IO(a, lock, false);
    if (!IO(a, save_reminders, &a->to_save)) IO(a, log, true, "No pude guardar los recordatorios");
}

/* Cada segundo: lo que venció suena si no hay conexión; conectado, lo dice el servidor (y si la conexión
 * estaba muerta sin saberse, suena al darla por perdida). */
static void check_reminders(sp_app_t *a)
{
    const int64_t t = IO(a, now_us);
    if (a->reminder_alert && t - a->reminder_alert_us > (int64_t)REMINDER_ALERT_MS * 1000) a->reminder_alert = false;
    if (t - a->last_check_us < 1000 * 1000) return;
    a->last_check_us = t;

    sp_reminder_t due[4];
    const int64_t now = IO(a, wall_s);
    IO(a, lock, true);
    const int before = a->reminders.count;
    const int n = sp_rem_take_due(&a->reminders, now, !a->authed, REMINDER_MAX_LATE_S, due, 4);
    const bool changed = a->reminders.count != before;
    IO(a, lock, false);
    if (changed) a->reminders_dirty = true;
    if (n == 0) return;

    for (int i = 0; i < n; i++) {
        char line[160];
        snprintf(line, sizeof line, "Recordatorio sin conexión: %s", due[i].text);
        info(a, line);
    }
    a->reminder_alert = true;
    a->reminder_alert_us = t;
    IO(a, set_bell, true); /* queda hasta que el servidor se entere */
    IO(a, chime);
    save_reminders(a); /* si se corta la luz antes de volver, igual se informa */
}

static void reply_device(sp_app_t *a, const char *id, const char *result_json, const char *error)
{
    char buf[512];
    const int n = error ? sp_build_device_error(buf, sizeof buf, id, error) : sp_build_device_ok(buf, sizeof buf, id, result_json);
    if (n > 0) IO(a, send_text, buf, n);
}

static void save_prefs(sp_app_t *a)
{
    const int volume = IO(a, volume), brightness = IO(a, brightness);
    IO(a, save_prefs, volume, brightness);
}

static void handle_device_command(sp_app_t *a, const sp_vc_event_t *ev)
{
    char result[256];
    switch (ev->cmd) {
    case SP_CMD_SET_VOLUME:
        if (ev->level < 0) return reply_device(a, ev->cmd_id, NULL, "Falta el nivel (0 a 100).");
        IO(a, set_volume, ev->level);
        save_prefs(a);
        snprintf(result, sizeof result, "{\"volume\":%d}", IO(a, volume));
        return reply_device(a, ev->cmd_id, result, NULL);
    case SP_CMD_SET_BRIGHTNESS:
        if (ev->level < 0) return reply_device(a, ev->cmd_id, NULL, "Falta el nivel (0 a 100).");
        IO(a, set_brightness, ev->level);
        save_prefs(a);
        snprintf(result, sizeof result, "{\"brightness\":%d}", IO(a, brightness));
        return reply_device(a, ev->cmd_id, result, NULL);
    case SP_CMD_STATUS: {
        IO(a, lock, true);
        const int saved = a->reminders.count;
        IO(a, lock, false);
        const sp_device_status_t st = {
            .volume = IO(a, volume),
            .brightness = IO(a, brightness),
            .display = IO(a, has_display),
            .firmware = a->cfg.firmware,
            .rssi = IO(a, rssi),
            .uptime_s = (long)(IO(a, now_us) / 1000000),
            .reminders = saved,
        };
        if (sp_build_status_json(result, sizeof result, &st) < 0) return reply_device(a, ev->cmd_id, NULL, "Estado demasiado largo.");
        return reply_device(a, ev->cmd_id, result, NULL);
    }
    case SP_CMD_UNKNOWN:
        break;
    }
    reply_device(a, ev->cmd_id, NULL, "El equipo no conoce esa orden.");
}

static void handle_button(sp_app_t *a, sp_button_event_t button)
{
    /* Un apretón corto con la campana sonando solo la apaga. */
    if (a->reminder_alert && (button == SP_BTN_APPROVE_SHORT || button == SP_BTN_REJECT_SHORT)) {
        a->reminder_alert = false;
        IO(a, play_stop);
        return;
    }
    switch (button) {
    case SP_BTN_NONE:
        break;
    case SP_BTN_APPROVE_SHORT:
        if (a->confirm_pending) send_confirm(a, true);
        else start_conversation(a);
        break;
    case SP_BTN_REJECT_SHORT:
        if (a->confirm_pending) {
            send_confirm(a, false);
        } else if (a->active || IO(a, playing)) {
            IO(a, play_stop);
            send_simple(a, "cancel");
            touch(a);
        }
        break;
    case SP_BTN_APPROVE_LONG:
        if (can_decide_pending(a)) decide_pending(a, true);
        break;
    case SP_BTN_REJECT_LONG:
        if (can_decide_pending(a)) {
            decide_pending(a, false);
            break;
        }
        a->confirm_pending = false;
        IO(a, play_stop);
        send_simple(a, "cancel");
        end_conversation(a);
        break;
    case SP_BTN_SETUP_LONG:
        IO(a, log, true, "Borrando la configuración y volviendo al portal");
        IO(a, factory_reset);
        break;
    }
}

/* El servidor dejó de hablar y la conexión sigue viva: lo que estaba diciendo se oyó. */
static void reminder_told(sp_app_t *a)
{
    if (!a->telling[0]) return;
    IO(a, lock, true);
    const int before = a->reminders.count;
    sp_rem_told(&a->reminders, a->telling, IO(a, wall_s));
    if (a->reminders.count != before) a->reminders_dirty = true;
    IO(a, lock, false);
    a->telling[0] = '\0';
}

static void handle_voice(sp_app_t *a, const sp_vc_event_t *ev)
{
    switch (ev->type) {
    case SP_VC_CONNECTED:
        send_auth(a);
        break;
    case SP_VC_AUTH_OK:
        a->authed = true;
        a->auth_failed = false;
        a->server_state = SP_STATE_IDLE;
        IO(a, version_ok);
        /* El servidor ya recibió lo que sonó sin conexión (va en `auth`) y lo va a decir. */
        IO(a, lock, true);
        if (a->reminders.fired_count > 0) {
            sp_rem_clear_fired(&a->reminders);
            a->reminders_dirty = true;
        }
        IO(a, lock, false);
        a->reminder_alert = false;
        IO(a, set_bell, false);
        info(a, "Listo. Di \"Hi ESP\" o aprieta Aprobar para hablar.");
        break;
    case SP_VC_AUTH_ERROR:
        a->auth_failed = true; /* token borrado o mal copiado: hay que volver al portal */
        break;
    case SP_VC_DISCONNECTED:
        a->authed = false;
        a->pending_id[0] = '\0';
        a->telling[0] = '\0'; /* no llegó a terminar: si venció hace poco, suena aquí */
        a->confirm_pending = false;
        a->server_state = SP_STATE_IDLE;
        if (a->active) {
            IO(a, set_streaming, false);
            a->active = false;
        }
        break;
    case SP_VC_STATE:
        if (ev->state == SP_STATE_UNKNOWN || ev->state == a->server_state) break;
        if (a->server_state == SP_STATE_SPEAKING) reminder_told(a);
        /* Después de pedir permiso, el próximo "pensando" es la decisión ya tomada. */
        if (ev->state == SP_STATE_THINKING || ev->state == SP_STATE_IDLE) a->confirm_pending = false;
        a->server_state = ev->state;
        touch(a);
        break;
    case SP_VC_CONFIRM_REQUIRED:
        a->confirm_pending = true;
        touch(a);
        break;
    case SP_VC_ANNOUNCE:
        touch(a);
        memcpy(a->telling, ev->reminder_id, sizeof a->telling);
        break;
    case SP_VC_PENDING:
        memcpy(a->pending_id, ev->pending_id, sizeof a->pending_id);
        memcpy(a->pending_hash, ev->pending_hash, sizeof a->pending_hash);
        break;
    case SP_VC_DEVICE_COMMAND:
        handle_device_command(a, ev);
        break;
    case SP_VC_REMINDERS: /* ya se guardó en memoria; el próximo tick la escribe */
    case SP_VC_PENDING_RESULT:
    case SP_VC_SERVER_ERROR:
        break;
    }
}

/* Cierra la conversación tras unos segundos en silencio esperando a la persona. */
static void check_followup(sp_app_t *a)
{
    if (!a->active || a->confirm_pending || IO(a, playing)) return;
    if (a->server_state != SP_STATE_LISTENING && a->server_state != SP_STATE_IDLE) return;
    int64_t last = a->last_activity_us;
    const int64_t speech = IO(a, last_speech_us);
    if (speech > last) last = speech;
    if (IO(a, now_us) - last > (int64_t)a->cfg.followup_ms * 1000) end_conversation(a);
}

void sp_app_init(sp_app_t *a, const sp_app_ports_t *ports, const sp_app_config_t *cfg, const sp_reminders_t *reminders)
{
    memset(a, 0, sizeof *a);
    a->io = *ports;
    a->cfg = *cfg;
    a->server_state = SP_STATE_IDLE;
    a->reminders = *reminders;
    if (a->reminders.fired_count > 0) IO(a, set_bell, true);
}

void sp_app_on_wake(sp_app_t *a)
{
    info(a, "Palabra de activación");
    start_conversation(a);
}

void sp_app_on_button(sp_app_t *a, sp_button_event_t button)
{
    handle_button(a, button);
}

void sp_app_on_voice(sp_app_t *a, const sp_vc_event_t *event)
{
    handle_voice(a, event);
}

void sp_app_tick(sp_app_t *a)
{
    check_followup(a);
    check_reminders(a);
    save_reminders(a);
    IO(a, show, mode(a));
}
