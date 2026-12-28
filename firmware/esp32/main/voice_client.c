#include "voice_client.h"

#include "audio.h"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_websocket_client.h"
#include "freertos/FreeRTOS.h"
#include "freertos/idf_additions.h"
#include "freertos/queue.h"
#include "freertos/stream_buffer.h"
#include "freertos/task.h"
#include "sp_limits.h"

#include <string.h>

static const char *TAG = "voz";

static esp_websocket_client_handle_t s_ws;
static sp_vc_cb_t s_cb;
static sp_vc_reminders_cb_t s_rem_cb;
static sp_rx_t s_rx;  /* solo la usa la tarea del socket */
static StreamBufferHandle_t s_mic; /* PCM16 que espera salir: escribe la tarea de audio, lee tx_task */
static volatile uint32_t s_mic_in;   /* bytes que entraron a la cola desde el arranque */
static volatile uint32_t s_mic_skip; /* los que entraron hasta aquí no se mandan */
static TaskHandle_t s_tx;

typedef struct {
    char *json;
    int len;
} tx_text_t;
static QueueHandle_t s_text; /* mensajes que esperan salir */
static bool s_online; /* hubo conexión desde el último aviso de corte */

static void on_rx_event(void *ctx, const sp_vc_event_t *ev)
{
    (void)ctx;
    if (ev->type == SP_VC_AUTH_OK) esp_websocket_client_set_reconnect_timeout(s_ws, SP_RECONNECT_MS);
    if (ev->type == SP_VC_AUTH_ERROR) esp_websocket_client_set_reconnect_timeout(s_ws, SP_RECONNECT_REJECTED_MS);
    if (s_cb) s_cb(ev);
}

static void on_rx_reminders(void *ctx, const sp_reminder_t *items, int count, int64_t server_now)
{
    (void)ctx;
    if (s_rem_cb) s_rem_cb(items, count, server_now);
}

static void on_rx_audio_begin(void *ctx, int sample_rate)
{
    (void)ctx;
    sp_audio_play_begin(sample_rate);
}

static void on_rx_audio(void *ctx, const uint8_t *data, size_t len)
{
    (void)ctx;
    sp_audio_play_write(data, len);
}

static void on_rx_audio_stop(void *ctx)
{
    (void)ctx;
    sp_audio_play_stop();
}

static void on_rx_log(void *ctx, bool warning, const char *message, const char *detail)
{
    (void)ctx;
    if (warning) ESP_LOGW(TAG, "%s%s%s", message, detail ? ": " : "", detail ? detail : "");
    else ESP_LOGI(TAG, "%s%s%s", message, detail ? ": " : "", detail ? detail : "");
}

static void emit(sp_vc_event_type_t type)
{
    const sp_vc_event_t ev = {.type = type, .state = SP_STATE_UNKNOWN};
    if (s_cb) s_cb(&ev);
}

static void drop_texts(void)
{
    tx_text_t msg;
    while (xQueueReceive(s_text, &msg, 0) == pdTRUE) heap_caps_free(msg.json);
}

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    (void)base;
    const esp_websocket_event_data_t *d = data;
    switch (id) {
    case WEBSOCKET_EVENT_CONNECTED:
        ESP_LOGI(TAG, "Conectado al servidor de voz");
        sp_rx_reset(&s_rx);
        drop_texts(); /* eran para la conexión anterior */
        s_online = true;
        emit(SP_VC_CONNECTED);
        break;
    case WEBSOCKET_EVENT_DISCONNECTED:
    case WEBSOCKET_EVENT_CLOSED:
        ESP_LOGW(TAG, "Desconectado del servidor de voz");
        /* También llega con cada reintento fallido: ahí no hay voz que cortar, pero puede sonar la campana. */
        if (s_online) sp_audio_play_stop();
        s_online = false;
        emit(SP_VC_DISCONNECTED);
        break;
    case WEBSOCKET_EVENT_DATA:
        sp_rx_frame(&s_rx, d->op_code, d->fin, d->payload_len, d->payload_offset, (const uint8_t *)d->data_ptr, d->data_len);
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

/* Todo lo que sale pasa por esta tarea, primero los mensajes y después el micrófono. Si la red se atasca,
 * espera ella: ni la tarea principal ni la del micrófono se frenan, y un "cancelar" no se pierde. */
static void tx_task(void *arg)
{
    (void)arg;
    static uint8_t block[2048];
    uint32_t taken = 0;
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        for (;;) {
            tx_text_t msg;
            if (xQueueReceive(s_text, &msg, 0) == pdTRUE) {
                if (sp_vc_connected()) esp_websocket_client_send_text(s_ws, msg.json, msg.len, pdMS_TO_TICKS(SP_TX_TIMEOUT_MS));
                heap_caps_free(msg.json);
                continue;
            }
            const size_t n = xStreamBufferReceive(s_mic, block, sizeof block, 0);
            if (n == 0) break;
            /* Lo que entró antes del último `sp_vc_mic_reset` es de otra conversación. */
            const int32_t stale = (int32_t)(s_mic_skip - taken);
            taken += n;
            const size_t from = stale <= 0 ? 0 : (size_t)stale < n ? (size_t)stale : n;
            if (from < n && sp_vc_connected()) {
                esp_websocket_client_send_bin(s_ws, (const char *)block + from, n - from, pdMS_TO_TICKS(SP_TX_TIMEOUT_MS));
            }
        }
    }
}

esp_err_t sp_vc_start(const char *url, sp_vc_cb_t cb)
{
    s_cb = cb;
    char *text = heap_caps_malloc(SP_RX_MAX_TEXT, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    s_mic = xStreamBufferCreateWithCaps(SP_MIC_QUEUE_BYTES, 1024, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    s_text = xQueueCreate(SP_TEXT_QUEUE, sizeof(tx_text_t));
    if (!text || !s_mic || !s_text) return ESP_ERR_NO_MEM;
    const sp_rx_handlers_t handlers = {
        .event = on_rx_event,
        .reminders = on_rx_reminders,
        .audio_begin = on_rx_audio_begin,
        .audio_write = on_rx_audio,
        .audio_stop = on_rx_audio_stop,
        .log = on_rx_log,
    };
    sp_rx_init(&s_rx, &handlers, text);
    const esp_websocket_client_config_t cfg = {
        .uri = url,
        .crt_bundle_attach = esp_crt_bundle_attach, /* solo se usa con wss:// */
        .reconnect_timeout_ms = SP_RECONNECT_MS,
        .enable_close_reconnect = true, /* si el servidor cierra bien (se reinicia), también hay que volver */
        .network_timeout_ms = 10000,
        .buffer_size = 4096,
        .task_stack = 6 * 1024,
        .task_prio = 6,
        .ping_interval_sec = SP_WS_PING_S,
        .pingpong_timeout_sec = SP_WS_PONG_TIMEOUT_S,
    };
    s_ws = esp_websocket_client_init(&cfg);
    if (!s_ws) return ESP_FAIL;
    ESP_ERROR_CHECK(esp_websocket_register_events(s_ws, WEBSOCKET_EVENT_ANY, on_event, NULL));
    /* Con wss:// cifra en esta pila: la misma que la tarea del cliente. */
    if (xTaskCreate(tx_task, "voz_tx", 6 * 1024, NULL, 6, &s_tx) != pdPASS) return ESP_ERR_NO_MEM;
    return esp_websocket_client_start(s_ws);
}

bool sp_vc_connected(void)
{
    return s_ws && esp_websocket_client_is_connected(s_ws);
}

esp_err_t sp_vc_send_text(const char *json, int len)
{
    if (!sp_vc_connected() || len <= 0) return ESP_ERR_INVALID_STATE;
    tx_text_t msg = {.json = heap_caps_malloc(len, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT), .len = len};
    if (!msg.json) return ESP_ERR_NO_MEM;
    memcpy(msg.json, json, len);
    if (xQueueSend(s_text, &msg, 0) != pdTRUE) {
        heap_caps_free(msg.json);
        return ESP_FAIL;
    }
    xTaskNotifyGive(s_tx);
    return ESP_OK;
}

void sp_vc_mic_reset(void)
{
    s_mic_skip = s_mic_in;
}

esp_err_t sp_vc_send_audio(const int16_t *pcm, size_t samples)
{
    static bool full;
    if (!sp_vc_connected()) return ESP_ERR_INVALID_STATE;
    const size_t bytes = samples * sizeof(int16_t);
    if (xStreamBufferSpacesAvailable(s_mic) < bytes) {
        if (!full) ESP_LOGW(TAG, "La red no alcanza: se pierde audio del micrófono");
        full = true;
        return ESP_FAIL;
    }
    full = false;
    s_mic_in += bytes; /* antes de encolar: así un corte en medio también lo cuenta */
    xStreamBufferSend(s_mic, pcm, bytes, 0);
    xTaskNotifyGive(s_tx);
    return ESP_OK;
}
