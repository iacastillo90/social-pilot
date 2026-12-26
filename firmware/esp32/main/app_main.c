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
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>

#include "audio.h"
#include "config_store.h"
#include "conv.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "net.h"
#include "nvs_flash.h"
#include "ota.h"
#include "portal.h"
#include "proto.h"
#include "reminders.h"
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

/* Solo la toca la tarea principal. La lógica está en conv.c, que se prueba en la PC. */
static sp_conv_t s_conv;
static int64_t s_reminder_alert_us;

/* Recordatorios: los escribe la tarea del socket (lista nueva) y la principal (vencidos). */
static sp_reminders_t s_rem;
static SemaphoreHandle_t s_rem_lock;
static volatile bool s_rem_dirty; /* hay cambios sin guardar en NVS */

#define REMINDER_MAX_LATE_S (30 * 60) /* más atrasado que esto (equipo apagado) no suena */
#define REMINDER_ALERT_MS (60 * 1000)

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

static bool io_send(void *ctx, const char *buf, int len)
{
    (void)ctx;
    return sp_vc_send_text(buf, len) == ESP_OK;
}

static void io_streaming(void *ctx, bool on)
{
    (void)ctx;
    sp_audio_set_streaming(on);
}

static void io_play_stop(void *ctx)
{
    (void)ctx;
    sp_audio_play_stop();
}

static bool io_playing(void *ctx)
{
    (void)ctx;
    return sp_audio_playing();
}

static int64_t io_last_speech(void *ctx)
{
    (void)ctx;
    return sp_audio_last_speech_us();
}

static int64_t io_now(void *ctx)
{
    (void)ctx;
    return esp_timer_get_time();
}

static void io_log(void *ctx, const char *msg)
{
    (void)ctx;
    ESP_LOGI(TAG, "%s", msg);
}

static void show(void)
{
    sp_ui_set(sp_conv_ui(&s_conv));
}

static void send_auth(void)
{
    static char buf[2048];
    static char fired_copy[SP_REM_MAX][SP_REM_ID_LEN];
    const char *fired[SP_REM_MAX];
    const char *caps[4];
    size_t ncaps = 0;
    caps[ncaps++] = "volume";
    caps[ncaps++] = "brightness";
    caps[ncaps++] = "offline_reminders";
    if (sp_ui_has_display()) caps[ncaps++] = "display";

    xSemaphoreTake(s_rem_lock, portMAX_DELAY);
    const char *ids[SP_REM_MAX];
    const int nfired = sp_rem_fired(&s_rem, ids, SP_REM_MAX);
    for (int i = 0; i < nfired; i++) {
        strlcpy(fired_copy[i], ids[i], sizeof fired_copy[i]);
        fired[i] = fired_copy[i];
    }
    xSemaphoreGive(s_rem_lock);

    const int n = sp_build_auth_ex(buf, sizeof buf, s_cfg.token, s_device_id, esp_app_get_description()->version, caps, ncaps,
                                   fired, (size_t)nfired);
    if (n > 0) sp_vc_send_text(buf, n);
}

/* Lista nueva del servidor (tarea del socket): también pone el reloj en hora. */
static void on_reminders(const sp_reminder_t *items, int count, int64_t server_now)
{
    if (sp_clock_valid(server_now)) {
        struct timeval now;
        gettimeofday(&now, NULL);
        if (llabs((long long)now.tv_sec - (long long)server_now) > 2) {
            const struct timeval tv = {.tv_sec = (time_t)server_now, .tv_usec = 0};
            settimeofday(&tv, NULL);
            ESP_LOGI(TAG, "Reloj en hora con el servidor");
        }
    }
    xSemaphoreTake(s_rem_lock, portMAX_DELAY);
    const int kept = sp_rem_replace(&s_rem, items, count);
    xSemaphoreGive(s_rem_lock);
    s_rem_dirty = true;
    ESP_LOGI(TAG, "%d recordatorios guardados para avisar sin conexión", kept);
}

static void save_reminders(void)
{
    if (!s_rem_dirty) return;
    s_rem_dirty = false;
    static sp_reminders_t copy;
    xSemaphoreTake(s_rem_lock, portMAX_DELAY);
    copy = s_rem;
    xSemaphoreGive(s_rem_lock);
    if (sp_reminders_save(&copy) != ESP_OK) ESP_LOGW(TAG, "No pude guardar los recordatorios");
}

static void clear_reminder_alert(void)
{
    sp_conv_set_alert(&s_conv, false);
    sp_ui_set_bell(false);
}

/* Cada segundo: lo que venció suena si no hay conexión; conectado, lo dice el servidor. */
static void check_reminders(void)
{
    static int64_t last_check_us;
    const int64_t t = esp_timer_get_time();
    if (s_conv.reminder_alert && t - s_reminder_alert_us > (int64_t)REMINDER_ALERT_MS * 1000) sp_conv_set_alert(&s_conv, false);
    if (t - last_check_us < 1000 * 1000) return;
    last_check_us = t;

    sp_reminder_t due[4];
    xSemaphoreTake(s_rem_lock, portMAX_DELAY);
    const int before = s_rem.count;
    const int n = sp_rem_take_due(&s_rem, (int64_t)time(NULL), !s_conv.authed, REMINDER_MAX_LATE_S, due, 4);
    const bool changed = s_rem.count != before;
    xSemaphoreGive(s_rem_lock);
    if (changed) s_rem_dirty = true;
    if (n == 0) return;

    for (int i = 0; i < n; i++) ESP_LOGI(TAG, "Recordatorio sin conexión: %s", due[i].text);
    sp_conv_set_alert(&s_conv, true);
    s_reminder_alert_us = t;
    sp_ui_set_bell(true); /* queda hasta que el servidor se entere */
    sp_audio_chime();
    save_reminders(); /* si se corta la luz antes de volver, igual se informa */
}

static void reply_device(const char *id, const char *result_json, const char *error)
{
    static char buf[512];
    const int n = error ? sp_build_device_error(buf, sizeof buf, id, error) : sp_build_device_ok(buf, sizeof buf, id, result_json);
    if (n > 0) sp_vc_send_text(buf, n);
}

static void handle_device_command(const sp_vc_event_t *ev)
{
    char result[256];
    switch (ev->cmd) {
    case SP_CMD_SET_VOLUME:
        if (ev->level < 0) return reply_device(ev->cmd_id, NULL, "Falta el nivel (0 a 100).");
        sp_audio_set_volume(ev->level);
        sp_prefs_save(sp_audio_volume(), sp_ui_brightness());
        snprintf(result, sizeof result, "{\"volume\":%d}", sp_audio_volume());
        ESP_LOGI(TAG, "Volumen %d", sp_audio_volume());
        return reply_device(ev->cmd_id, result, NULL);
    case SP_CMD_SET_BRIGHTNESS:
        if (ev->level < 0) return reply_device(ev->cmd_id, NULL, "Falta el nivel (0 a 100).");
        sp_ui_set_brightness(ev->level);
        sp_prefs_save(sp_audio_volume(), sp_ui_brightness());
        snprintf(result, sizeof result, "{\"brightness\":%d}", sp_ui_brightness());
        ESP_LOGI(TAG, "Brillo %d", sp_ui_brightness());
        return reply_device(ev->cmd_id, result, NULL);
    case SP_CMD_STATUS: {
        wifi_ap_record_t ap;
        xSemaphoreTake(s_rem_lock, portMAX_DELAY);
        const int saved = s_rem.count;
        xSemaphoreGive(s_rem_lock);
        const sp_device_status_t st = {
            .volume = sp_audio_volume(),
            .brightness = sp_ui_brightness(),
            .display = sp_ui_has_display(),
            .firmware = esp_app_get_description()->version,
            .rssi = esp_wifi_sta_get_ap_info(&ap) == ESP_OK ? ap.rssi : 0,
            .uptime_s = (long)(esp_timer_get_time() / 1000000),
            .reminders = saved,
        };
        if (sp_build_status_json(result, sizeof result, &st) < 0) return reply_device(ev->cmd_id, NULL, "Estado demasiado largo.");
        return reply_device(ev->cmd_id, result, NULL);
    }
    case SP_CMD_UNKNOWN:
        break;
    }
    reply_device(ev->cmd_id, NULL, "El equipo no conoce esa orden.");
}

static void handle_button(sp_button_event_t button)
{
    if (sp_conv_button(&s_conv, button) == SP_CONV_RESET_SETUP) {
        ESP_LOGW(TAG, "Borrando la configuración y volviendo al portal");
        sp_config_erase();
        esp_restart();
    }
}

static void handle_voice(const sp_vc_event_t *ev)
{
    switch (ev->type) {
    case SP_VC_CONNECTED:
        send_auth();
        break;
    case SP_VC_AUTH_OK:
        sp_conv_auth_ok(&s_conv);
        sp_ota_mark_valid();
        /* El servidor ya recibió lo que sonó sin conexión (va en `auth`) y lo va a decir. */
        xSemaphoreTake(s_rem_lock, portMAX_DELAY);
        if (s_rem.fired_count > 0) {
            sp_rem_clear_fired(&s_rem);
            s_rem_dirty = true;
        }
        xSemaphoreGive(s_rem_lock);
        clear_reminder_alert();
        ESP_LOGI(TAG, "Listo. Decí \"Hi ESP\" o apretá Aprobar para hablar.");
#if CONFIG_SP_QEMU
        {
            /* Sin palabra de activación en el emulador: abre una conversación al conectarse. */
            static bool started;
            if (!started) {
                started = true;
                sp_conv_start(&s_conv);
            }
        }
#endif
        break;
    case SP_VC_AUTH_ERROR:
        sp_conv_auth_error(&s_conv);
        break;
    case SP_VC_DISCONNECTED:
        sp_conv_disconnected(&s_conv);
        break;
    case SP_VC_STATE:
        sp_conv_state(&s_conv, ev->state);
        break;
    case SP_VC_CONFIRM_REQUIRED:
        sp_conv_confirm_required(&s_conv);
        break;
    case SP_VC_ANNOUNCE:
        sp_conv_touch(&s_conv);
        break;
    case SP_VC_PENDING:
        sp_conv_pending(&s_conv, ev->pending_id, ev->pending_hash);
        break;
    case SP_VC_DEVICE_COMMAND:
        handle_device_command(ev);
        break;
    case SP_VC_REMINDERS:
        save_reminders();
        break;
    case SP_VC_PENDING_RESULT:
    case SP_VC_SERVER_ERROR:
        break;
    }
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
    const sp_conv_io_t io = {
        .send_text = io_send,
        .set_streaming = io_streaming,
        .play_stop = io_play_stop,
        .playing = io_playing,
        .last_speech_us = io_last_speech,
        .now_us = io_now,
        .log = io_log,
    };
    sp_conv_init(&s_conv, &io, (int64_t)CONFIG_SP_FOLLOWUP_MS * 1000);
    s_events = xQueueCreate(16, sizeof(app_event_t));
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

#if CONFIG_SP_QEMU
    /* En el emulador no hay portal (no hay Wi-Fi): el servidor y el token vienen de Kconfig. */
    memset(&s_cfg, 0, sizeof s_cfg);
    strlcpy(s_cfg.server, CONFIG_SP_QEMU_SERVER, sizeof s_cfg.server);
    strlcpy(s_cfg.token, CONFIG_SP_QEMU_TOKEN, sizeof s_cfg.token);
    ESP_LOGW(TAG, "Variante QEMU: Ethernet virtual, audio falso. No grabar en un equipo real.");
#else
    const bool force_setup = sp_ui_setup_held_at_boot();
    if (force_setup) sp_config_erase();
    if (sp_config_load(&s_cfg) != ESP_OK || !sp_config_complete(&s_cfg)) {
        sp_ui_set(SP_UI_SETUP);
        ESP_ERROR_CHECK(sp_portal_run());
        return; /* el portal reinicia el equipo al guardar */
    }
#endif

    sp_ui_set(SP_UI_OFFLINE);
    if (sp_net_connect(&s_cfg, 30000) != ESP_OK) {
        ESP_LOGW(TAG, "Sin Wi-Fi todavía; sigo intentando (mantener Config 1,5 s para cambiar la red)");
    }
    ESP_ERROR_CHECK(sp_audio_init(on_wake, on_frame));
    sp_reminders_load(&s_rem);
    if (s_rem.fired_count > 0) sp_ui_set_bell(true);
    sp_vc_set_reminders_cb(on_reminders);
    ESP_ERROR_CHECK(sp_vc_start(s_cfg.server, on_voice));
    if (sp_ota_start(s_cfg.ota_url) != ESP_OK) ESP_LOGW(TAG, "La URL de actualización no es https; la ignoro");

    for (;;) {
        app_event_t ev;
        if (xQueueReceive(s_events, &ev, pdMS_TO_TICKS(100)) == pdTRUE) {
            switch (ev.kind) {
            case EV_WAKE:
                ESP_LOGI(TAG, "Palabra de activación");
                sp_conv_start(&s_conv);
                break;
            case EV_BUTTON:
                handle_button(ev.button);
                break;
            case EV_VOICE:
                handle_voice(&ev.voice);
                break;
            }
        }
        sp_conv_tick(&s_conv);
        check_reminders();
        save_reminders();
        show();
    }
}
