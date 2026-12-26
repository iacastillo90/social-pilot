/*
 * Lo que QEMU no emula del equipo, de mentira: micrófono, parlante, luces, botones y Wi-Fi (la red va por
 * Ethernet emulada). El resto del firmware es el de ../../main, sin cambios.
 *
 * El puerto serie hace de persona, una letra por vez:
 *   w  dice "Hi ESP"      h  dice la frase grabada (jfk.pcm)     r  reinicia
 * y las líneas "QEMU ..." cuentan qué se vería o se oiría.
 */
#include <stdio.h>
#include <string.h>

#include "audio.h"
#include "driver/uart.h"
#include "esp_check.h"
#include "esp_eth.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "net.h"
#include "ota.h"
#include "play_queue.h"
#include "portal.h"
#include "proto.h"
#include "sp_limits.h"
#include "ui.h"

#define MIC_FRAME 512 /* 32 ms, como entrega ESP-SR */

extern const uint8_t voice_start[] asm("_binary_jfk_pcm_start");
extern const uint8_t voice_end[] asm("_binary_jfk_pcm_end");

static sp_wake_cb_t s_on_wake;
static sp_frame_cb_t s_on_frame;
static volatile bool s_streaming;
static volatile size_t s_voice_at = SIZE_MAX; /* por dónde va la grabación; SIZE_MAX: callado */
static volatile int64_t s_last_speech_us;
static volatile int s_volume;
static SemaphoreHandle_t s_play_lock;
static sp_pq_t s_play;
static sp_pq_writer_t s_writer;

/* ---- Micrófono ---- */

static void mic_task(void *arg)
{
    (void)arg;
    static int16_t frame[MIC_FRAME];
    const size_t total = voice_end - voice_start;
    TickType_t next = xTaskGetTickCount();
    for (;;) {
        vTaskDelayUntil(&next, pdMS_TO_TICKS(MIC_FRAME * 1000 / SP_MIC_SAMPLE_RATE));
        if (!s_streaming) continue;
        memset(frame, 0, sizeof frame);
        const size_t at = s_voice_at;
        if (at < total) {
            const size_t n = total - at < sizeof frame ? total - at : sizeof frame;
            memcpy(frame, voice_start + at, n);
            s_voice_at = at + n < total ? at + n : SIZE_MAX;
            s_last_speech_us = esp_timer_get_time();
        }
        s_on_frame(frame, MIC_FRAME);
    }
}

/* ---- Parlante: consume la cola a la velocidad del audio ---- */

static void speaker_task(void *arg)
{
    (void)arg;
    static uint8_t buf[SP_SPEAKER_CHUNK];
    uint32_t gen = 0;
    int64_t sounded_us = 0, free_at = 0, peak = 0;
    for (;;) {
        sp_pq_chunk_t chunk;
        xSemaphoreTake(s_play_lock, portMAX_DELAY);
        const size_t n = sp_pq_read(&s_play, buf, sizeof buf, &chunk);
        const bool cut = chunk.gen != gen;
        if (n == 0 && esp_timer_get_time() > free_at + SP_SPEAKER_IDLE_MS * 1000) sp_pq_idle(&s_play);
        const bool playing = sp_pq_playing(&s_play);
        xSemaphoreGive(s_play_lock);
        if (sounded_us > 0 && (cut || (n == 0 && !playing))) {
            printf("QEMU parlante %d ms, pico %d%s\n", (int)(sounded_us / 1000), (int)peak, cut ? ", cortado" : "");
            sounded_us = peak = 0;
        }
        gen = chunk.gen;
        if (n == 0) {
            vTaskDelay(pdMS_TO_TICKS(5));
            continue;
        }
        sp_pcm16_apply_gain((int16_t *)buf, n / 2, sp_volume_gain_q15(s_volume));
        for (size_t i = 0; i < n / 2; i++) {
            const int v = ((int16_t *)buf)[i];
            if (v > peak) peak = v;
        }
        const int64_t us = (int64_t)(n / 2) * 1000000 / chunk.rate, now = esp_timer_get_time();
        sounded_us += us;
        free_at = (free_at > now ? free_at : now) + us;
        if (free_at > now) vTaskDelay(pdMS_TO_TICKS((free_at - now) / 1000));
    }
}

esp_err_t sp_audio_init(sp_wake_cb_t on_wake, sp_frame_cb_t on_frame)
{
    s_on_wake = on_wake;
    s_on_frame = on_frame;
    uint8_t *play = heap_caps_malloc(SP_PLAY_BUFFER_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    s_play_lock = xSemaphoreCreateMutex();
    if (!play || !s_play_lock) return ESP_ERR_NO_MEM;
    sp_pq_init(&s_play, play, SP_PLAY_BUFFER_BYTES);
    xTaskCreate(mic_task, "mic", 4 * 1024, NULL, 7, NULL);
    xTaskCreate(speaker_task, "speaker", 4 * 1024, NULL, 9, NULL);
    return ESP_OK;
}

void sp_audio_set_streaming(bool on) { s_streaming = on; }

void sp_audio_play_begin(int sample_rate)
{
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    sp_pq_begin(&s_play, &s_writer, sample_rate);
    xSemaphoreGive(s_play_lock);
}

void sp_audio_play_write(const uint8_t *data, size_t len)
{
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    sp_pq_write(&s_play, &s_writer, data, len);
    xSemaphoreGive(s_play_lock);
}

void sp_audio_play_stop(void)
{
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    sp_pq_stop(&s_play);
    xSemaphoreGive(s_play_lock);
}

bool sp_audio_playing(void)
{
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    const bool playing = sp_pq_playing(&s_play);
    xSemaphoreGive(s_play_lock);
    return playing;
}

int64_t sp_audio_last_speech_us(void) { return s_last_speech_us; }
void sp_audio_set_volume(int level) { s_volume = level; }
int sp_audio_volume(void) { return s_volume; }
void sp_audio_chime(void) { printf("QEMU campana\n"); }

/* ---- Luces y botones ---- */

static int s_brightness;

static void person_task(void *arg)
{
    (void)arg;
    uint8_t key;
    for (;;) {
        if (uart_read_bytes(UART_NUM_0, &key, 1, portMAX_DELAY) != 1) continue;
        if (key == 'w' && s_on_wake) s_on_wake();
        if (key == 'h') s_voice_at = 0;
        if (key == 'r') esp_restart();
    }
}

esp_err_t sp_ui_init(sp_button_cb_t on_button)
{
    (void)on_button;
    ESP_RETURN_ON_ERROR(uart_driver_install(UART_NUM_0, 256, 0, 0, NULL, 0), "qemu", "puerto serie");
    return xTaskCreate(person_task, "person", 3 * 1024, NULL, 5, NULL) == pdPASS ? ESP_OK : ESP_ERR_NO_MEM;
}

void sp_ui_set(sp_ui_mode_t mode)
{
    static int shown = -1;
    static const char *const names[] = {"encendiendo", "configurar", "sin conexión", "esperando", "escuchando", "pensando",
                                        "hablando", "pide permiso", "token rechazado", "acción en cola", "recordatorio"};
    if ((int)mode == shown) return;
    shown = mode;
    printf("QEMU luces: %s\n", names[mode]);
}

void sp_ui_set_brightness(int level) { s_brightness = level; }
int sp_ui_brightness(void) { return s_brightness; }
void sp_ui_set_bell(bool on) { (void)on; }
bool sp_ui_has_display(void) { return false; }
bool sp_ui_setup_held_at_boot(void) { return false; }

/* ---- Red: Ethernet emulada (open_eth) en lugar de Wi-Fi ---- */

static EventGroupHandle_t s_net;

static void on_net(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    (void)data;
    if (base == IP_EVENT && id == IP_EVENT_ETH_GOT_IP) xEventGroupSetBits(s_net, 1);
    if (base == ETH_EVENT && id == ETHERNET_EVENT_DISCONNECTED) xEventGroupClearBits(s_net, 1);
}

esp_err_t sp_net_init(void)
{
    s_net = xEventGroupCreate();
    ESP_RETURN_ON_ERROR(esp_netif_init(), "qemu", "netif");
    return esp_event_loop_create_default();
}

esp_err_t sp_net_connect(const sp_config_t *cfg, int timeout_ms)
{
    (void)cfg;
    const esp_netif_config_t netif_cfg = ESP_NETIF_DEFAULT_ETH();
    esp_netif_t *netif = esp_netif_new(&netif_cfg);
    const eth_mac_config_t mac_cfg = ETH_MAC_DEFAULT_CONFIG();
    eth_phy_config_t phy_cfg = ETH_PHY_DEFAULT_CONFIG();
    phy_cfg.autonego_timeout_ms = 100;
    esp_eth_mac_t *mac = esp_eth_mac_new_openeth(&mac_cfg);
    esp_eth_phy_t *phy = esp_eth_phy_new_dp83848(&phy_cfg);
    const esp_eth_config_t eth_cfg = ETH_DEFAULT_CONFIG(mac, phy);
    esp_eth_handle_t eth = NULL;
    ESP_RETURN_ON_ERROR(esp_eth_driver_install(&eth_cfg, &eth), "qemu", "ethernet");
    ESP_RETURN_ON_ERROR(esp_netif_attach(netif, esp_eth_new_netif_glue(eth)), "qemu", "netif");
    ESP_RETURN_ON_ERROR(esp_event_handler_register(ETH_EVENT, ESP_EVENT_ANY_ID, on_net, NULL), "qemu", "eventos");
    ESP_RETURN_ON_ERROR(esp_event_handler_register(IP_EVENT, IP_EVENT_ETH_GOT_IP, on_net, NULL), "qemu", "eventos");
    ESP_RETURN_ON_ERROR(esp_eth_start(eth), "qemu", "ethernet");
    return xEventGroupWaitBits(s_net, 1, pdFALSE, pdTRUE, pdMS_TO_TICKS(timeout_ms)) & 1 ? ESP_OK : ESP_ERR_TIMEOUT;
}

bool sp_net_connected(void) { return s_net && (xEventGroupGetBits(s_net) & 1); }
int sp_net_rssi(void) { return 0; }

void sp_net_device_id(char *out, size_t cap)
{
    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_ETH);
    snprintf(out, cap, "sp-%02x%02x%02x", mac[3], mac[4], mac[5]);
}

/* ---- Portal y actualizaciones: fuera de esta prueba ---- */

esp_err_t sp_portal_run(void)
{
    printf("QEMU portal\n");
    return ESP_OK;
}
esp_err_t sp_ota_start(const char *manifest_url) { (void)manifest_url; return ESP_OK; }
void sp_ota_mark_valid(void) { printf("QEMU version aceptada por el servidor\n"); }
