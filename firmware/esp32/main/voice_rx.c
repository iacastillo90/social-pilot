#include "voice_rx.h"

#include <string.h>

#include "cJSON.h"

static void note(sp_rx_t *rx, bool warning, const char *message, const char *detail)
{
    if (rx->on.log) rx->on.log(rx->on.ctx, warning, message, detail);
}

static void emit(sp_rx_t *rx, sp_vc_event_type_t type, sp_state_t state)
{
    const sp_vc_event_t ev = {.type = type, .state = state};
    rx->on.event(rx->on.ctx, &ev);
}

static const char *text_of(const cJSON *msg, const char *key)
{
    const cJSON *item = cJSON_GetObjectItemCaseSensitive(msg, key);
    return cJSON_IsString(item) ? item->valuestring : NULL;
}

/* false si no es texto o no entra: aprobar o responder algo truncado no sirve. */
static bool copy_whole(char *out, size_t cap, const char *in)
{
    if (!in || !in[0] || strlen(in) >= cap) return false;
    memcpy(out, in, strlen(in) + 1);
    return true;
}

static void emit_pending(sp_rx_t *rx, const cJSON *msg)
{
    sp_vc_event_t ev = {.type = SP_VC_PENDING};
    const cJSON *count = cJSON_GetObjectItemCaseSensitive(msg, "count");
    ev.pending_count = cJSON_IsNumber(count) ? count->valueint : 0;
    const cJSON *action = cJSON_GetObjectItemCaseSensitive(msg, "action");
    if (cJSON_IsObject(action)) {
        if (copy_whole(ev.pending_id, sizeof ev.pending_id, text_of(action, "id")) &&
            copy_whole(ev.pending_hash, sizeof ev.pending_hash, text_of(action, "payloadHash"))) {
            note(rx, false, "Espera aprobación", text_of(action, "summary"));
        } else {
            ev.pending_id[0] = ev.pending_hash[0] = '\0';
        }
    }
    rx->on.event(rx->on.ctx, &ev);
}

static void emit_device_command(sp_rx_t *rx, const cJSON *msg)
{
    sp_vc_event_t ev = {.type = SP_VC_DEVICE_COMMAND};
    /* Sin un id que entre no hay a quién responder: se ignora y el servidor da el error por tiempo. */
    if (!copy_whole(ev.cmd_id, sizeof ev.cmd_id, text_of(msg, "id"))) return;
    ev.cmd = sp_parse_device_cmd(text_of(msg, "name"));
    const cJSON *args = cJSON_GetObjectItemCaseSensitive(msg, "args");
    const cJSON *level = cJSON_IsObject(args) ? cJSON_GetObjectItemCaseSensitive(args, "level") : NULL;
    ev.level = cJSON_IsNumber(level) ? sp_clamp_level(level->valuedouble) : -1;
    rx->on.event(rx->on.ctx, &ev);
}

static void emit_announce(sp_rx_t *rx, const cJSON *msg)
{
    sp_vc_event_t ev = {.type = SP_VC_ANNOUNCE, .state = SP_STATE_UNKNOWN};
    const char *id = text_of(msg, "reminderId");
    if (id && strlen(id) < sizeof ev.reminder_id) memcpy(ev.reminder_id, id, strlen(id) + 1);
    rx->on.event(rx->on.ctx, &ev);
}

static void handle_reminders(sp_rx_t *rx, const cJSON *msg)
{
    const cJSON *items = cJSON_GetObjectItemCaseSensitive(msg, "items");
    const cJSON *now = cJSON_GetObjectItemCaseSensitive(msg, "now");
    if (!cJSON_IsArray(items)) return;
    int n = 0;
    const cJSON *item;
    cJSON_ArrayForEach(item, items)
    {
        if (n >= SP_REM_MAX) break;
        const cJSON *at = cJSON_GetObjectItemCaseSensitive(item, "at");
        const char *text = text_of(item, "text");
        if (!cJSON_IsNumber(at)) continue;
        if (sp_rem_make(&rx->items[n], text_of(item, "id"), (int64_t)at->valuedouble, text ? text : "")) n++;
    }
    if (rx->on.reminders) rx->on.reminders(rx->on.ctx, rx->items, n, cJSON_IsNumber(now) ? (int64_t)now->valuedouble : 0);
    emit(rx, SP_VC_REMINDERS, SP_STATE_UNKNOWN);
}

static void handle_text(sp_rx_t *rx, const char *json, size_t len)
{
    cJSON *msg = cJSON_ParseWithLength(json, len);
    if (!msg) {
        note(rx, true, "Mensaje que no es JSON", NULL);
        return;
    }
    const char *type = text_of(msg, "type");
    const char *t = type ? type : "";
    if (strcmp(t, "auth_ok") == 0) {
        emit(rx, SP_VC_AUTH_OK, SP_STATE_UNKNOWN);
    } else if (strcmp(t, "auth_error") == 0) {
        note(rx, true, "El servidor rechazó el token", text_of(msg, "reason"));
        emit(rx, SP_VC_AUTH_ERROR, SP_STATE_UNKNOWN);
    } else if (strcmp(t, "state") == 0) {
        emit(rx, SP_VC_STATE, sp_parse_state(text_of(msg, "state")));
    } else if (strcmp(t, "audio_start") == 0) {
        const cJSON *rate = cJSON_GetObjectItemCaseSensitive(msg, "sampleRate");
        rx->on.audio_begin(rx->on.ctx, cJSON_IsNumber(rate) ? rate->valueint : 22050);
    } else if (strcmp(t, "audio_stop") == 0) {
        rx->on.audio_stop(rx->on.ctx);
    } else if (strcmp(t, "confirmation_required") == 0) {
        emit(rx, SP_VC_CONFIRM_REQUIRED, SP_STATE_UNKNOWN);
    } else if (strcmp(t, "announce") == 0) {
        emit_announce(rx, msg);
    } else if (strcmp(t, "transcription") == 0) {
        note(rx, false, "Oí", text_of(msg, "text"));
    } else if (strcmp(t, "pending") == 0) {
        emit_pending(rx, msg);
    } else if (strcmp(t, "pending_result") == 0) {
        note(rx, false, "Acción", text_of(msg, "status"));
        emit(rx, SP_VC_PENDING_RESULT, SP_STATE_UNKNOWN);
    } else if (strcmp(t, "device_command") == 0) {
        emit_device_command(rx, msg);
    } else if (strcmp(t, "reminders") == 0) {
        handle_reminders(rx, msg);
    } else if (strcmp(t, "error") == 0) {
        note(rx, true, "Error del servidor", text_of(msg, "code"));
        emit(rx, SP_VC_SERVER_ERROR, SP_STATE_UNKNOWN);
    }
    cJSON_Delete(msg);
}

void sp_rx_init(sp_rx_t *rx, const sp_rx_handlers_t *handlers, char *text)
{
    memset(rx, 0, sizeof *rx);
    rx->on = *handlers;
    rx->text = text;
}

void sp_rx_reset(sp_rx_t *rx)
{
    rx->len = 0;
    rx->overflow = false;
    rx->cont_op = 0;
}

void sp_rx_frame(sp_rx_t *rx, uint8_t op_code, bool fin, size_t payload_len, size_t payload_offset, const uint8_t *data, size_t len)
{
    uint8_t op = op_code;
    if (op == 0x0) op = rx->cont_op; /* continuación */
    else if (op == 0x1 || op == 0x2) rx->cont_op = op;

    if (op == 0x2) {
        if (len > 0) rx->on.audio_write(rx->on.ctx, data, len);
        return;
    }
    if (op != 0x1) return; /* ping, pong y cierre los maneja el cliente */

    if (op_code == 0x1 && payload_offset == 0) {
        rx->len = 0;
        rx->overflow = false;
    }
    if (rx->len + len > SP_RX_MAX_TEXT) {
        rx->overflow = true;
    } else if (len > 0) {
        memcpy(rx->text + rx->len, data, len);
        rx->len += len;
    }
    if (fin && payload_offset + len >= payload_len) {
        if (rx->overflow) note(rx, true, "Mensaje de texto demasiado largo; lo ignoro", NULL);
        else handle_text(rx, rx->text, rx->len);
        rx->len = 0;
        rx->overflow = false;
    }
}
