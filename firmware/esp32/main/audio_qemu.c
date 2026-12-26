/*
 * Audio falso para QEMU (CONFIG_SP_QEMU): no hay I2S ni ESP-SR. Cuando se abre la
 * conversación, el "micrófono" manda 800 ms de un tono y después silencio, que el
 * servidor toma como una frase. El "parlante" solo cuenta lo que recibe.
 */
#include <math.h>
#include <string.h>

#include "audio.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "proto.h"

static const char *TAG = "audio-qemu";
#define FRAME 512 /* 32 ms a 16 kHz */

static sp_frame_cb_t s_on_frame;
static volatile bool s_streaming;
static volatile int64_t s_stream_since;
static volatile size_t s_played;
static volatile bool s_playing;
static int s_volume = 70;

static void mic_task(void *arg)
{
    (void)arg;
    static int16_t frame[FRAME];
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(32));
        if (!s_streaming || !s_on_frame) continue;
        const int64_t ms = (esp_timer_get_time() - s_stream_since) / 1000;
        for (int i = 0; i < FRAME; i++) {
            frame[i] = (ms < 800) ? (int16_t)(8000 * sinf(2.0f * 3.14159265f * 220.0f * (float)i / 16000.0f)) : 0;
        }
        s_on_frame(frame, FRAME);
    }
}

esp_err_t sp_audio_init(sp_wake_cb_t on_wake, sp_frame_cb_t on_frame)
{
    (void)on_wake;
    s_on_frame = on_frame;
    xTaskCreate(mic_task, "mic_qemu", 4096, NULL, 5, NULL);
    ESP_LOGI(TAG, "Audio falso: sin I2S ni ESP-SR");
    return ESP_OK;
}

void sp_audio_set_streaming(bool on)
{
    if (on && !s_streaming) s_stream_since = esp_timer_get_time();
    s_streaming = on;
}

void sp_audio_play_begin(int sample_rate)
{
    s_played = 0;
    s_playing = true;
    ESP_LOGI(TAG, "Respuesta a %d Hz", sample_rate);
}

void sp_audio_play_write(const uint8_t *data, size_t len)
{
    (void)data;
    const size_t before = s_played;
    s_played += len;
    if (before == 0 || before / 16384 != s_played / 16384) ESP_LOGI(TAG, "QEMU: %u bytes de audio recibidos", (unsigned)s_played);
}

void sp_audio_play_stop(void)
{
    s_playing = false;
}

bool sp_audio_playing(void)
{
    return false;
}

int64_t sp_audio_last_speech_us(void)
{
    return 0;
}

void sp_audio_set_volume(int level)
{
    s_volume = level;
}

int sp_audio_volume(void)
{
    return s_volume;
}

void sp_audio_chime(void)
{
    ESP_LOGI(TAG, "Campana");
}
