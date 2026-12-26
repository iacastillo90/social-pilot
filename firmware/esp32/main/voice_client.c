#include "voice_client.h"

#include <stdlib.h>
#include <string.h>

#include "audio.h"
#include "cJSON.h"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_websocket_client.h"

static const char *TAG = "voz";

#define MAX_TEXT_FRAME (16 * 1024)
#define RECONNECT_MS 3000
#define RECONNECT_REJECTED_MS 60000 /* token rechazado: insistir cada 3 s no lo arregla */

static esp_websocket_client_handle_t s_ws;
static sp_vc_cb_t s_cb;
static sp_vc_reminders_cb_t s_rem_cb;
static sp_reminder_t s_rem_buf[SP_REM_MAX]; /* solo la usa la tarea del socket */
static char *s_text;       /* mensaje de texto en armado (puede llegar en partes) */
static size_t s_text_len;
static bool s_text_overflow;
static bool s_online;     /* hubo conexión desde el último aviso de corte */
static uint8_t s_cont_op;  /* tipo del último marco, para las continuaciones */

static void emit(sp_vc_event_type_t type, sp_state_t state)
{
    if (!s_cb) return;
    const sp_vc_event_t ev = {.type = type, .state = state};
    s_cb(&ev);
}

static void emit_pending(const cJSON *msg)
{
    if (!s_cb) return;
    sp_vc_event_t ev = {.type = SP_VC_PENDING};
    const cJSON *count = cJSON_GetObjectItemCaseSensitive(msg, "count");
    ev.pending_count = cJSON_IsNumber(count) ? count->valueint : 0;
    const cJSON *action = cJSON_GetObjectItemCaseSensitive(msg, "action");
    const cJSON *id = cJSON_IsObject(action) ? cJSON_GetObjectItemCaseSensitive(action, "id") : NULL;
    const cJSON *hash = cJSON_IsObject(action) ? cJSON_GetObjectItemCaseSensitive(action, "payloadHash") : NULL;
    /* Un id o hash que no entra se descarta: aprobar algo truncado no sirve. */
    if (cJSON_IsString(id) && cJSON_IsString(hash) && strlen(id->valuestring) < sizeof ev.pending_id &&
        strlen(hash->valuestring) < sizeof ev.pending_hash) {
        strlcpy(ev.pending_id, id->valuestring, sizeof ev.pending_id);
        strlcpy(ev.pending_hash, hash->valuestring, sizeof ev.pending_hash);
        const cJSON *summary = cJSON_GetObjectItemCaseSensitive(action, "summary");
        if (cJSON_IsString(summary)) ESP_LOGI(TAG, "Espera aprobación: %s", summary->valuestring);
    }
    s_cb(&ev);
}

static void emit_device_command(const cJSON *msg)
{
    if (!s_cb) return;
    sp_vc_event_t ev = {.type = SP_VC_DEVICE_COMMAND};
    const cJSON *id = cJSON_GetObjectItemCaseSensitive(msg, "id");
    /* Sin un id que entre no hay a quién responder: se ignora y el servidor da el error por tiempo. */
    if (!cJSON_IsString(id) || !id->valuestring[0] || strlen(id->valuestring) >= sizeof ev.cmd_id) return;
    strlcpy(ev.cmd_id, id->valuestring, sizeof ev.cmd_id);
    const cJSON *name = cJSON_GetObjectItemCaseSensitive(msg, "name");
    ev.cmd = sp_parse_device_cmd(cJSON_IsString(name) ? name->valuestring : NULL);
    const cJSON *args = cJSON_GetObjectItemCaseSensitive(msg, "args");
    const cJSON *level = cJSON_IsObject(args) ? cJSON_GetObjectItemCaseSensitive(args, "level") : NULL;
    ev.level = cJSON_IsNumber(level) ? sp_clamp_level(level->valuedouble) : -1;
    s_cb(&ev);
}

static void handle_reminders(const cJSON *msg)
{
    const cJSON *items = cJSON_GetObjectItemCaseSensitive(msg, "items");
    const cJSON *now = cJSON_GetObjectItemCaseSensitive(msg, "now");
    if (!cJSON_IsArray(items)) return;
    int n = 0;
    const cJSON *item;
    cJSON_ArrayForEach(item, items)
    {
        if (n >= SP_REM_MAX) break;
        const cJSON *id = cJSON_GetObjectItemCaseSensitive(item, "id");
        const cJSON *at = cJSON_GetObjectItemCaseSensitive(item, "at");
        const cJSON *text = cJSON_GetObjectItemCaseSensitive(item, "text");
        if (!cJSON_IsString(id) || !cJSON_IsNumber(at)) continue;
        if (sp_rem_make(&s_rem_buf[n], id->valuestring, (int64_t)at->valuedouble, cJSON_IsString(text) ? text->valuestring : "")) n++;
    }
    if (s_rem_cb) s_rem_cb(s_rem_buf, n, cJSON_IsNumber(now) ? (int64_t)now->valuedouble : 0);
    emit(SP_VC_REMINDERS, SP_STATE_UNKNOWN);
}

static void handle_text(const char *json, size_t len)
{
    cJSON *msg = cJSON_ParseWithLength(json, len);
    if (!msg) {
        ESP_LOGW(TAG, "Mensaje que no es JSON");
        return;
    }
    const cJSON *type = cJSON_GetObjectItemCaseSensitive(msg, "type");
    const char *t = cJSON_IsString(type) ? type->valuestring : "";
    if (strcmp(t, "auth_ok") == 0) {
        esp_websocket_client_set_reconnect_timeout(s_ws, RECONNECT_MS);
        emit(SP_VC_AUTH_OK, SP_STATE_UNKNOWN);
    } else if (strcmp(t, "auth_error") == 0) {
        const cJSON *reason = cJSON_GetObjectItemCaseSensitive(msg, "reason");
        ESP_LOGE(TAG, "El servidor rechazó el token: %s", cJSON_IsString(reason) ? reason->valuestring : "?");
        esp_websocket_client_set_reconnect_timeout(s_ws, RECONNECT_REJECTED_MS);
        emit(SP_VC_AUTH_ERROR, SP_STATE_UNKNOWN);
    } else if (strcmp(t, "state") == 0) {
        const cJSON *state = cJSON_GetObjectItemCaseSensitive(msg, "state");
        emit(SP_VC_STATE, sp_parse_state(cJSON_IsString(state) ? state->valuestring : ""));
    } else if (strcmp(t, "audio_start") == 0) {
        const cJSON *rate = cJSON_GetObjectItemCaseSensitive(msg, "sampleRate");
        sp_audio_play_begin(cJSON_IsNumber(rate) ? rate->valueint : 22050);
    } else if (strcmp(t, "audio_stop") == 0) {
        sp_audio_play_stop();
    } else if (strcmp(t, "confirmation_required") == 0) {
        emit(SP_VC_CONFIRM_REQUIRED, SP_STATE_UNKNOWN);
    } else if (strcmp(t, "announce") == 0) {
        emit(SP_VC_ANNOUNCE, SP_STATE_UNKNOWN);
    } else if (strcmp(t, "transcription") == 0) {
        const cJSON *text = cJSON_GetObjectItemCaseSensitive(msg, "text");
        if (cJSON_IsString(text)) ESP_LOGI(TAG, "Oí: %s", text->valuestring);
    } else if (strcmp(t, "pending") == 0) {
        emit_pending(msg);
    } else if (strcmp(t, "pending_result") == 0) {
        const cJSON *status = cJSON_GetObjectItemCaseSensitive(msg, "status");
        ESP_LOGI(TAG, "Acción %s", cJSON_IsString(status) ? status->valuestring : "?");
        emit(SP_VC_PENDING_RESULT, SP_STATE_UNKNOWN);
    } else if (strcmp(t, "device_command") == 0) {
        emit_device_command(msg);
    } else if (strcmp(t, "reminders") == 0) {
        handle_reminders(msg);
    } else if (strcmp(t, "error") == 0) {
        const cJSON *code = cJSON_GetObjectItemCaseSensitive(msg, "code");
        ESP_LOGW(TAG, "Error del servidor: %s", cJSON_IsString(code) ? code->valuestring : "?");
        emit(SP_VC_SERVER_ERROR, SP_STATE_UNKNOWN);
    }
    cJSON_Delete(msg);
}

static void on_data(const esp_websocket_event_data_t *d)
{
    uint8_t op = d->op_code;
    if (op == 0x0) op = s_cont_op; /* continuación */
    else if (op == 0x1 || op == 0x2) s_cont_op = op;

    if (op == 0x2) {
        sp_audio_play_write((const uint8_t *)d->data_ptr, d->data_len);
        return;
    }
    if (op != 0x1) return; /* ping, pong y cierre los maneja el cliente */

    if (d->op_code == 0x1 && d->payload_offset == 0) {
        s_text_len = 0;
        s_text_overflow = false;
    }
    if (s_text_len + d->data_len > MAX_TEXT_FRAME) {
        s_text_overflow = true;
    } else if (d->data_len > 0) {
        memcpy(s_text + s_text_len, d->data_ptr, d->data_len);
        s_text_len += d->data_len;
    }
    const bool frame_done = d->payload_offset + d->data_len >= d->payload_len;
    if (frame_done && d->fin) {
        if (s_text_overflow) ESP_LOGW(TAG, "Mensaje de texto demasiado largo; lo ignoro");
        else handle_text(s_text, s_text_len);
        s_text_len = 0;
        s_text_overflow = false;
    }
}

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    (void)base;
    const esp_websocket_event_data_t *d = data;
    switch (id) {
    case WEBSOCKET_EVENT_CONNECTED:
        ESP_LOGI(TAG, "Conectado al servidor de voz");
        s_text_len = 0;
        s_online = true;
        emit(SP_VC_CONNECTED, SP_STATE_UNKNOWN);
        break;
    case WEBSOCKET_EVENT_DISCONNECTED:
    case WEBSOCKET_EVENT_CLOSED:
        ESP_LOGW(TAG, "Desconectado del servidor de voz");
        /* También llega con cada reintento fallido: ahí no hay voz que cortar, pero puede sonar la campana. */
        if (s_online) sp_audio_play_stop();
        s_online = false;
        emit(SP_VC_DISCONNECTED, SP_STATE_UNKNOWN);
        break;
    case WEBSOCKET_EVENT_DATA:
        on_data(d);
        break;
    case WEBSOCKET_EVENT_ERROR:
        ESP_LOGW(TAG, "Error de conexión con el servidor de voz");
        break;
    default:
        break;
    }
}

void sp_vc_set_reminders_cb(sp_vc_reminders_cb_t cb)
{
    s_rem_cb = cb;
}

esp_err_t sp_vc_start(const char *url, sp_vc_cb_t cb)
{
    s_cb = cb;
    s_text = heap_caps_malloc(MAX_TEXT_FRAME, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!s_text) s_text = malloc(MAX_TEXT_FRAME); /* sin PSRAM (QEMU): RAM interna */
    if (!s_text) return ESP_ERR_NO_MEM;
    const esp_websocket_client_config_t cfg = {
        .uri = url,
        .crt_bundle_attach = esp_crt_bundle_attach, /* solo se usa con wss:// */
        .reconnect_timeout_ms = RECONNECT_MS,
        .enable_close_reconnect = true, /* si el servidor cierra bien (se reinicia), también hay que volver */
        .network_timeout_ms = 10000,
        .buffer_size = 4096,
        .task_stack = 6 * 1024,
        .task_prio = 6,
        .ping_interval_sec = 15,
    };
    s_ws = esp_websocket_client_init(&cfg);
    if (!s_ws) return ESP_FAIL;
    ESP_ERROR_CHECK(esp_websocket_register_events(s_ws, WEBSOCKET_EVENT_ANY, on_event, NULL));
    return esp_websocket_client_start(s_ws);
}

bool sp_vc_connected(void)
{
    return s_ws && esp_websocket_client_is_connected(s_ws);
}

esp_err_t sp_vc_send_text(const char *json, int len)
{
    if (!sp_vc_connected() || len <= 0) return ESP_ERR_INVALID_STATE;
    return esp_websocket_client_send_text(s_ws, json, len, pdMS_TO_TICKS(1000)) == len ? ESP_OK : ESP_FAIL;
}

esp_err_t sp_vc_send_audio(const int16_t *pcm, size_t samples)
{
    if (!sp_vc_connected()) return ESP_ERR_INVALID_STATE;
    const int bytes = (int)(samples * sizeof(int16_t));
    /* Si la red se atasca, se pierde un bloque de audio en vez de frenar el micrófono. */
    return esp_websocket_client_send_bin(s_ws, (const char *)pcm, bytes, pdMS_TO_TICKS(200)) == bytes ? ESP_OK
                                                                                                      : ESP_FAIL;
}
