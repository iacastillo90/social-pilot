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

/* Solo los toca la tarea principal. */
static bool s_authed;
static bool s_auth_failed;
static bool s_active;          /* conversación abierta: el micrófono transmite */
static bool s_confirm_pending;
static sp_state_t s_server_state = SP_STATE_IDLE;
static char s_pending_id[64];   /* acción de la cola que el botón aprueba (vacío: ninguna) */
static char s_pending_hash[96];
static int64_t s_last_activity_us;
static bool s_reminder_alert;  /* sonó un recordatorio sin conexión y nadie lo vio todavía */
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
    if (s_reminder_alert && !s_active) return sp_ui_set(SP_UI_REMINDER);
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
    s_reminder_alert = false;
    sp_ui_set_bell(false);
}

/* Cada segundo: lo que venció suena si no hay conexión; conectado, lo dice el servidor. */
static void check_reminders(void)
{
    static int64_t last_check_us;
    const int64_t t = esp_timer_get_time();
    if (s_reminder_alert && t - s_reminder_alert_us > (int64_t)REMINDER_ALERT_MS * 1000) s_reminder_alert = false;
    if (t - last_check_us < 1000 * 1000) return;
    last_check_us = t;

    sp_reminder_t due[4];
    xSemaphoreTake(s_rem_lock, portMAX_DELAY);
    const int before = s_rem.count;
    const int n = sp_rem_take_due(&s_rem, (int64_t)time(NULL), !s_authed, REMINDER_MAX_LATE_S, due, 4);
    const bool changed = s_rem.count != before;
    xSemaphoreGive(s_rem_lock);
    if (changed) s_rem_dirty = true;
    if (n == 0) return;

    for (int i = 0; i < n; i++) ESP_LOGI(TAG, "Recordatorio sin conexión: %s", due[i].text);
    s_reminder_alert = true;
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
    /* Un apretón corto con la campana sonando solo la apaga. */
    if (s_reminder_alert && (button == SP_BTN_APPROVE_SHORT || button == SP_BTN_REJECT_SHORT)) {
        s_reminder_alert = false;
        sp_audio_play_stop();
        return;
    }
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
        /* El servidor ya recibió lo que sonó sin conexión (va en `auth`) y lo va a decir. */
        xSemaphoreTake(s_rem_lock, portMAX_DELAY);
        if (s_rem.fired_count > 0) {
            sp_rem_clear_fired(&s_rem);
            s_rem_dirty = true;
        }
        xSemaphoreGive(s_rem_lock);
        clear_reminder_alert();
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
        check_reminders();
        save_reminders();
        show();
    }
}
