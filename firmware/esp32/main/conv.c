#include "conv.h"

#include <stdio.h>
#include <string.h>

static void say(sp_conv_t *c, const char *msg)
{
    if (c->io.log) c->io.log(c->io.ctx, msg);
}

static bool send(sp_conv_t *c, const char *buf, int n)
{
    return n > 0 && c->io.send_text(c->io.ctx, buf, n);
}

static void send_simple(sp_conv_t *c, const char *type)
{
    char buf[64];
    send(c, buf, sp_build_simple(buf, sizeof buf, type));
}

static void touch(sp_conv_t *c)
{
    c->last_activity_us = c->io.now_us(c->io.ctx);
}

static bool playing(sp_conv_t *c)
{
    return c->io.playing(c->io.ctx);
}

void sp_conv_init(sp_conv_t *c, const sp_conv_io_t *io, int64_t followup_us)
{
    memset(c, 0, sizeof *c);
    c->io = *io;
    c->followup_us = followup_us;
    c->server_state = SP_STATE_IDLE;
}

void sp_conv_start(sp_conv_t *c)
{
    if (!c->authed || c->active) return;
    char buf[96];
    send_simple(c, "wake_word_detected");
    if (!send(c, buf, sp_build_audio_start(buf, sizeof buf, SP_MIC_SAMPLE_RATE, true))) return;
    c->active = true;
    c->io.set_streaming(c->io.ctx, true);
    touch(c);
    say(c, "Escuchando");
}

void sp_conv_end(sp_conv_t *c)
{
    if (!c->active) return;
    c->io.set_streaming(c->io.ctx, false);
    c->active = false;
    send_simple(c, "audio_end");
    say(c, "Fin de la conversación");
}

static void send_confirm(sp_conv_t *c, bool approve)
{
    char buf[64];
    if (send(c, buf, sp_build_confirm(buf, sizeof buf, approve))) {
        c->confirm_pending = false;
        touch(c);
    }
}

/* Solo con la conversación cerrada: así un apretón largo nunca se confunde con otra cosa. */
static bool can_decide_pending(const sp_conv_t *c)
{
    return c->authed && c->pending_id[0] && !c->active && !c->confirm_pending;
}

static void decide_pending(sp_conv_t *c, bool approve)
{
    char buf[256];
    if (send(c, buf, sp_build_decide_pending(buf, sizeof buf, c->pending_id, approve, c->pending_hash))) {
        say(c, approve ? "Apruebo la acción de la cola" : "Rechazo la acción de la cola");
        c->io.play_stop(c->io.ctx);
        c->pending_id[0] = '\0'; /* el servidor manda el próximo estado de la cola */
    }
}

sp_conv_result_t sp_conv_button(sp_conv_t *c, sp_button_event_t button)
{
    /* Un apretón corto con la campana sonando solo la apaga. */
    if (c->reminder_alert && (button == SP_BTN_APPROVE_SHORT || button == SP_BTN_REJECT_SHORT)) {
        c->reminder_alert = false;
        c->io.play_stop(c->io.ctx);
        return SP_CONV_OK;
    }
    switch (button) {
    case SP_BTN_APPROVE_SHORT:
        if (c->confirm_pending) send_confirm(c, true);
        else sp_conv_start(c);
        break;
    case SP_BTN_REJECT_SHORT:
        if (c->confirm_pending) {
            send_confirm(c, false);
        } else if (c->active || playing(c)) {
            c->io.play_stop(c->io.ctx);
            send_simple(c, "cancel");
            touch(c);
        }
        break;
    case SP_BTN_APPROVE_LONG:
        if (can_decide_pending(c)) decide_pending(c, true);
        break;
    case SP_BTN_REJECT_LONG:
        if (can_decide_pending(c)) {
            decide_pending(c, false);
            break;
        }
        c->confirm_pending = false;
        c->io.play_stop(c->io.ctx);
        send_simple(c, "cancel");
        sp_conv_end(c);
        break;
    case SP_BTN_SETUP_LONG:
        return SP_CONV_RESET_SETUP;
    }
    return SP_CONV_OK;
}

void sp_conv_auth_ok(sp_conv_t *c)
{
    c->authed = true;
    c->auth_failed = false;
    c->server_state = SP_STATE_IDLE;
    c->reminder_alert = false; /* lo que sonó sin conexión ya va en `auth`: lo dice el servidor */
}

void sp_conv_auth_error(sp_conv_t *c)
{
    c->auth_failed = true; /* token borrado o mal copiado: hay que volver al portal */
}

void sp_conv_disconnected(sp_conv_t *c)
{
    c->authed = false;
    c->pending_id[0] = '\0';
    c->confirm_pending = false;
    c->server_state = SP_STATE_IDLE;
    if (c->active) {
        c->io.set_streaming(c->io.ctx, false);
        c->active = false;
    }
}

void sp_conv_state(sp_conv_t *c, sp_state_t state)
{
    if (state == SP_STATE_UNKNOWN || state == c->server_state) return;
    /* Después de pedir permiso, el próximo "pensando" es la decisión ya tomada. */
    if (state == SP_STATE_THINKING || state == SP_STATE_IDLE) c->confirm_pending = false;
    c->server_state = state;
    touch(c);
}

void sp_conv_confirm_required(sp_conv_t *c)
{
    c->confirm_pending = true;
    touch(c);
}

void sp_conv_touch(sp_conv_t *c)
{
    touch(c);
}

void sp_conv_pending(sp_conv_t *c, const char *id, const char *payload_hash)
{
    snprintf(c->pending_id, sizeof c->pending_id, "%s", id ? id : "");
    snprintf(c->pending_hash, sizeof c->pending_hash, "%s", payload_hash ? payload_hash : "");
}

void sp_conv_set_alert(sp_conv_t *c, bool on)
{
    c->reminder_alert = on;
}

bool sp_conv_tick(sp_conv_t *c)
{
    if (!c->active || c->confirm_pending || playing(c)) return false;
    if (c->server_state != SP_STATE_LISTENING && c->server_state != SP_STATE_IDLE) return false;
    int64_t last = c->last_activity_us;
    const int64_t speech = c->io.last_speech_us(c->io.ctx);
    if (speech > last) last = speech;
    if (c->io.now_us(c->io.ctx) - last <= c->followup_us) return false;
    sp_conv_end(c);
    return true;
}

sp_ui_mode_t sp_conv_ui(sp_conv_t *c)
{
    if (c->auth_failed) return SP_UI_ERROR;
    if (c->reminder_alert && !c->active) return SP_UI_REMINDER;
    if (!c->authed) return SP_UI_OFFLINE;
    if (c->confirm_pending) return SP_UI_CONFIRM;
    if (playing(c) || c->server_state == SP_STATE_SPEAKING) return SP_UI_SPEAKING;
    if (c->server_state == SP_STATE_THINKING) return SP_UI_THINKING;
    if (c->active) return SP_UI_LISTENING;
    return c->pending_id[0] ? SP_UI_PENDING : SP_UI_IDLE;
}
