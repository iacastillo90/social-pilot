/*
 * Social Pilot: asistente de voz en un ESP32-S3.
 *
 * Flujo: al encender lee la configuración; si falta (o se mantuvo el botón de
 * configuración), abre el portal. Si no, se conecta al Wi-Fi y al servidor de
 * voz con su token. "Hi ESP" o el botón Aprobar abren una conversación: el
 * micrófono queda abierto (el servidor detecta cuándo termina cada frase) hasta
 * que pasan unos segundos sin que nadie hable. Las acciones que piden permiso se
 * aprueban o rechazan con los botones o por voz.
 */
#include <stdio.h>
#include <string.h>

#include "audio.h"
#include "config_store.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "net.h"
#include "nvs_flash.h"
#include "ota.h"
#include "portal.h"
#include "proto.h"
#include "sdkconfig.h"
#include "ui.h"
#include "voice_client.h"

static const char *TAG = "app";

typedef enum { EV_WAKE = 1, EV_BUTTON, EV_VOICE } app_event_kind_t;

typedef struct {
    app_event_kind_t kind;
    sp_button_event_t button;
    sp_vc_event_t voice;
} app_event_t;

static QueueHandle_t s_events;
static sp_config_t s_cfg;
static char s_device_id[16];

/* Solo los toca la tarea principal. */
static bool s_authed;
static bool s_auth_failed;
static bool s_active;          /* conversación abierta: el micrófono transmite */
static bool s_confirm_pending;
static sp_state_t s_server_state = SP_STATE_IDLE;
static char s_pending_id[64];   /* acción de la cola que el botón aprueba (vacío: ninguna) */
static char s_pending_hash[96];
static int64_t s_last_activity_us;

static void post(const app_event_t *ev)
{
    if (s_events) xQueueSend(s_events, ev, 0);
}

static void on_wake(void)
{
    const app_event_t ev = {.kind = EV_WAKE};
    post(&ev);
}

static void on_button(sp_button_event_t button)
{
    const app_event_t ev = {.kind = EV_BUTTON, .button = button};
    post(&ev);
}

static void on_voice(const sp_vc_event_t *voice)
{
    const app_event_t ev = {.kind = EV_VOICE, .voice = *voice};
    post(&ev);
}

static void on_frame(const int16_t *pcm, size_t samples)
{
    sp_vc_send_audio(pcm, samples);
}

static void send_simple(const char *type)
{
    char buf[64];
    const int n = sp_build_simple(buf, sizeof buf, type);
    if (n > 0) sp_vc_send_text(buf, n);
}

static void touch(void)
{
    s_last_activity_us = esp_timer_get_time();
}

static void show(void)
{
    if (s_auth_failed) return sp_ui_set(SP_UI_ERROR);
    if (!s_authed) return sp_ui_set(SP_UI_OFFLINE);
    if (s_confirm_pending) return sp_ui_set(SP_UI_CONFIRM);
    if (sp_audio_playing() || s_server_state == SP_STATE_SPEAKING) return sp_ui_set(SP_UI_SPEAKING);
    if (s_server_state == SP_STATE_THINKING) return sp_ui_set(SP_UI_THINKING);
    if (s_active) return sp_ui_set(SP_UI_LISTENING);
    sp_ui_set(s_pending_id[0] ? SP_UI_PENDING : SP_UI_IDLE);
}

static void start_conversation(void)
{
    if (!s_authed) {
        sp_ui_set(SP_UI_ERROR);
        return;
    }
    if (s_active) return;
    char buf[96];
    send_simple("wake_word_detected");
    const int n = sp_build_audio_start(buf, sizeof buf, SP_MIC_SAMPLE_RATE, true);
    if (n <= 0 || sp_vc_send_text(buf, n) != ESP_OK) return;
    s_active = true;
    sp_audio_set_streaming(true);
    touch();
    ESP_LOGI(TAG, "Escuchando");
}

static void end_conversation(void)
{
    if (!s_active) return;
    sp_audio_set_streaming(false);
    s_active = false;
    send_simple("audio_end");
    ESP_LOGI(TAG, "Fin de la conversación");
}

static void send_confirm(bool approve)
{
    char buf[64];
    const int n = sp_build_confirm(buf, sizeof buf, approve);
    if (n > 0 && sp_vc_send_text(buf, n) == ESP_OK) {
        s_confirm_pending = false;
        touch();
    }
}

/* Solo con la conversación cerrada: así un apretón largo nunca se confunde con otra cosa. */
static bool can_decide_pending(void)
{
    return s_authed && s_pending_id[0] && !s_active && !s_confirm_pending;
}

static void decide_pending(bool approve)
{
    char buf[256];
    const int n = sp_build_decide_pending(buf, sizeof buf, s_pending_id, approve, s_pending_hash);
    if (n > 0 && sp_vc_send_text(buf, n) == ESP_OK) {
        ESP_LOGI(TAG, "%s la acción %s", approve ? "Apruebo" : "Rechazo", s_pending_id);
        sp_audio_play_stop();
        s_pending_id[0] = '\0'; /* el servidor manda el próximo estado de la cola */
    }
}

static void send_auth(void)
{
    char buf[400];
    const int n = sp_build_auth(buf, sizeof buf, s_cfg.token, s_device_id, esp_app_get_description()->version);
    if (n > 0) sp_vc_send_text(buf, n);
}

static void handle_button(sp_button_event_t button)
{
    switch (button) {
    case SP_BTN_APPROVE_SHORT:
        if (s_confirm_pending) send_confirm(true);
        else start_conversation();
        break;
    case SP_BTN_REJECT_SHORT:
        if (s_confirm_pending) {
            send_confirm(false);
        } else if (s_active || sp_audio_playing()) {
            sp_audio_play_stop();
            send_simple("cancel");
            touch();
        }
        break;
    case SP_BTN_APPROVE_LONG:
        if (can_decide_pending()) decide_pending(true);
        break;
    case SP_BTN_REJECT_LONG:
        if (can_decide_pending()) {
            decide_pending(false);
            break;
        }
        s_confirm_pending = false;
        sp_audio_play_stop();
        send_simple("cancel");
        end_conversation();
        break;
    case SP_BTN_SETUP_LONG:
        ESP_LOGW(TAG, "Borrando la configuración y volviendo al portal");
        sp_config_erase();
        esp_restart();
        break;
    }
}

static void handle_voice(const sp_vc_event_t *ev)
{
    switch (ev->type) {
    case SP_VC_CONNECTED:
        send_auth();
        break;
    case SP_VC_AUTH_OK:
        s_authed = true;
        s_auth_failed = false;
        s_server_state = SP_STATE_IDLE;
        sp_ota_mark_valid();
        ESP_LOGI(TAG, "Listo. Decí \"Hi ESP\" o apretá Aprobar para hablar.");
        break;
    case SP_VC_AUTH_ERROR:
        s_auth_failed = true; /* token borrado o mal copiado: hay que volver al portal */
        break;
    case SP_VC_DISCONNECTED:
        s_authed = false;
        s_pending_id[0] = '\0';
        s_confirm_pending = false;
        s_server_state = SP_STATE_IDLE;
        if (s_active) {
            sp_audio_set_streaming(false);
            s_active = false;
        }
        break;
    case SP_VC_STATE:
        if (ev->state == SP_STATE_UNKNOWN || ev->state == s_server_state) break;
        /* Después de pedir permiso, el próximo "pensando" es la decisión ya tomada. */
        if (ev->state == SP_STATE_THINKING || ev->state == SP_STATE_IDLE) s_confirm_pending = false;
        s_server_state = ev->state;
        touch();
        break;
    case SP_VC_CONFIRM_REQUIRED:
        s_confirm_pending = true;
        touch();
        break;
    case SP_VC_ANNOUNCE:
        touch();
        break;
    case SP_VC_PENDING:
        strlcpy(s_pending_id, ev->pending_id, sizeof s_pending_id);
        strlcpy(s_pending_hash, ev->pending_hash, sizeof s_pending_hash);
        break;
    case SP_VC_PENDING_RESULT:
    case SP_VC_SERVER_ERROR:
        break;
    }
}

/* Cierra la conversación tras unos segundos en silencio esperando a la persona. */
static void check_followup(void)
{
    if (!s_active || s_confirm_pending || sp_audio_playing()) return;
    if (s_server_state != SP_STATE_LISTENING && s_server_state != SP_STATE_IDLE) return;
    int64_t last = s_last_activity_us;
    const int64_t speech = sp_audio_last_speech_us();
    if (speech > last) last = speech;
    if (esp_timer_get_time() - last > (int64_t)CONFIG_SP_FOLLOWUP_MS * 1000) end_conversation();
}

static void init_nvs(void)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
}

void app_main(void)
{
    init_nvs();
    s_events = xQueueCreate(16, sizeof(app_event_t));
    ESP_ERROR_CHECK(sp_ui_init(on_button));
    sp_ui_set(SP_UI_BOOT);
    ESP_ERROR_CHECK(sp_net_init());
    sp_net_device_id(s_device_id, sizeof s_device_id);
    ESP_LOGI(TAG, "Social Pilot %s, equipo %s", esp_app_get_description()->version, s_device_id);

    const bool force_setup = sp_ui_setup_held_at_boot();
    if (force_setup) sp_config_erase();
    if (sp_config_load(&s_cfg) != ESP_OK || !sp_config_complete(&s_cfg)) {
        sp_ui_set(SP_UI_SETUP);
        ESP_ERROR_CHECK(sp_portal_run());
        return; /* el portal reinicia el equipo al guardar */
    }

    sp_ui_set(SP_UI_OFFLINE);
    if (sp_net_connect(&s_cfg, 30000) != ESP_OK) {
        ESP_LOGW(TAG, "Sin Wi-Fi todavía; sigo intentando (mantener Config 1,5 s para cambiar la red)");
    }
    ESP_ERROR_CHECK(sp_audio_init(on_wake, on_frame));
    ESP_ERROR_CHECK(sp_vc_start(s_cfg.server, on_voice));
    if (sp_ota_start(s_cfg.ota_url) != ESP_OK) ESP_LOGW(TAG, "La URL de actualización no es https; la ignoro");

    for (;;) {
        app_event_t ev;
        if (xQueueReceive(s_events, &ev, pdMS_TO_TICKS(100)) == pdTRUE) {
            switch (ev.kind) {
            case EV_WAKE:
                ESP_LOGI(TAG, "Palabra de activación");
                start_conversation();
                break;
            case EV_BUTTON:
                handle_button(ev.button);
                break;
            case EV_VOICE:
                handle_voice(&ev.voice);
                break;
            }
        }
        check_followup();
        show();
    }
}
