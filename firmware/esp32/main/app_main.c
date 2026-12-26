/*
 * Social Pilot: asistente de voz en un ESP32-S3.
 *
 * Flujo: al encender lee la configuración; si falta (o se mantuvo el botón de
 * configuración), abre el portal. Si no, se conecta al Wi-Fi y al servidor de
 * voz con su token. "Hi ESP" o el botón Aprobar abren una conversación: el
 * micrófono queda abierto (el servidor detecta cuándo termina cada frase) hasta
 * que pasan unos segundos sin que nadie hable. Las acciones que piden permiso se
 * aprueban o rechazan con los botones o por voz.
 *
 * El asistente también maneja el equipo (volumen, brillo, estado) con órdenes
 * del servidor, y el equipo guarda los próximos recordatorios: si a la hora de
 * uno no hay conexión, suena una campana y al volver se lo cuenta al servidor,
 * que dice qué era.
 *
 * Aquí solo se conecta el hardware: las decisiones están en app_logic.c, que también
 * corre en la PC.
 */
#include <sys/time.h>
#include <time.h>

#include "app_logic.h"
#include "audio.h"
#include "config_store.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "net.h"
#include "nvs_flash.h"
#include "ota.h"
#include "portal.h"
#include "sdkconfig.h"
#include "sp_limits.h"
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
static SemaphoreHandle_t s_rem_lock;
static sp_config_t s_cfg;
static char s_device_id[16];
static sp_app_t s_app;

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

static void on_reminders(const sp_reminder_t *items, int count, int64_t server_now)
{
    sp_app_on_reminders(&s_app, items, count, server_now);
}

/* Lo que la lógica necesita del equipo. */
static int64_t io_now(void *ctx) { (void)ctx; return esp_timer_get_time(); }
static int64_t io_wall(void *ctx) { (void)ctx; return (int64_t)time(NULL); }
static void io_set_wall(void *ctx, int64_t seconds)
{
    (void)ctx;
    const struct timeval tv = {.tv_sec = (time_t)seconds, .tv_usec = 0};
    settimeofday(&tv, NULL);
}
static void io_lock(void *ctx, bool take)
{
    (void)ctx;
    if (take) xSemaphoreTake(s_rem_lock, portMAX_DELAY);
    else xSemaphoreGive(s_rem_lock);
}
static void io_log(void *ctx, bool warning, const char *message)
{
    (void)ctx;
    if (warning) ESP_LOGW(TAG, "%s", message);
    else ESP_LOGI(TAG, "%s", message);
}
static bool io_send_text(void *ctx, const char *json, int len) { (void)ctx; return sp_vc_send_text(json, len) == ESP_OK; }
static bool io_link_up(void *ctx) { (void)ctx; return sp_net_connected(); }
static int io_rssi(void *ctx) { (void)ctx; return sp_net_rssi(); }
static void io_set_streaming(void *ctx, bool on)
{
    (void)ctx;
    if (!on) sp_audio_set_streaming(false);
    sp_vc_mic_reset(); /* lo que quedó de una conversación no se manda en otra */
    if (on) sp_audio_set_streaming(true);
}
static bool io_playing(void *ctx) { (void)ctx; return sp_audio_playing(); }
static void io_play_stop(void *ctx) { (void)ctx; sp_audio_play_stop(); }
static void io_chime(void *ctx) { (void)ctx; sp_audio_chime(); }
static int64_t io_last_speech(void *ctx) { (void)ctx; return sp_audio_last_speech_us(); }
static void io_set_volume(void *ctx, int level) { (void)ctx; sp_audio_set_volume(level); }
static int io_volume(void *ctx) { (void)ctx; return sp_audio_volume(); }
static void io_show(void *ctx, sp_ui_mode_t mode) { (void)ctx; sp_ui_set(mode); }
static void io_set_bell(void *ctx, bool on) { (void)ctx; sp_ui_set_bell(on); }
static void io_set_brightness(void *ctx, int level) { (void)ctx; sp_ui_set_brightness(level); }
static int io_brightness(void *ctx) { (void)ctx; return sp_ui_brightness(); }
static bool io_has_display(void *ctx) { (void)ctx; return sp_ui_has_display(); }
static void io_save_prefs(void *ctx, int volume, int brightness) { (void)ctx; sp_prefs_save(volume, brightness); }
static bool io_save_reminders(void *ctx, const sp_reminders_t *r) { (void)ctx; return sp_reminders_save(r) == ESP_OK; }
static void io_version_ok(void *ctx) { (void)ctx; sp_ota_mark_valid(); }
static void io_factory_reset(void *ctx)
{
    (void)ctx;
    sp_config_erase();
    esp_restart();
}

static const sp_app_ports_t s_ports = {
    .now_us = io_now,
    .wall_s = io_wall,
    .set_wall = io_set_wall,
    .lock = io_lock,
    .log = io_log,
    .send_text = io_send_text,
    .link_up = io_link_up,
    .rssi = io_rssi,
    .set_streaming = io_set_streaming,
    .playing = io_playing,
    .play_stop = io_play_stop,
    .chime = io_chime,
    .last_speech_us = io_last_speech,
    .set_volume = io_set_volume,
    .volume = io_volume,
    .show = io_show,
    .set_bell = io_set_bell,
    .set_brightness = io_set_brightness,
    .brightness = io_brightness,
    .has_display = io_has_display,
    .save_prefs = io_save_prefs,
    .save_reminders = io_save_reminders,
    .version_ok = io_version_ok,
    .factory_reset = io_factory_reset,
};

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
    s_events = xQueueCreate(SP_EVENT_QUEUE, sizeof(app_event_t));
    s_rem_lock = xSemaphoreCreateMutex();
    ESP_ERROR_CHECK(sp_ui_init(on_button));
    int volume = CONFIG_SP_VOLUME_DEFAULT, brightness = 100;
    sp_prefs_load(&volume, &brightness);
    sp_ui_set_brightness(brightness);
    sp_audio_set_volume(volume);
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
    static sp_reminders_t saved;
    sp_reminders_load(&saved);
    const sp_app_config_t app_cfg = {
        .token = s_cfg.token,
        .device_id = s_device_id,
        .firmware = esp_app_get_description()->version,
        .followup_ms = CONFIG_SP_FOLLOWUP_MS,
    };
    sp_app_init(&s_app, &s_ports, &app_cfg, &saved);
    sp_vc_set_reminders_cb(on_reminders);
    ESP_ERROR_CHECK(sp_vc_start(s_cfg.server, on_voice));
    if (sp_ota_start(s_cfg.ota_url) != ESP_OK) ESP_LOGW(TAG, "La URL de actualización no es https; la ignoro");

    for (;;) {
        app_event_t ev;
        if (xQueueReceive(s_events, &ev, pdMS_TO_TICKS(SP_TICK_MS)) == pdTRUE) {
            switch (ev.kind) {
            case EV_WAKE:
                sp_app_on_wake(&s_app);
                break;
            case EV_BUTTON:
                sp_app_on_button(&s_app, ev.button);
                break;
            case EV_VOICE:
                sp_app_on_voice(&s_app, &ev.voice);
                break;
            }
        }
        sp_app_tick(&s_app);
    }
}
