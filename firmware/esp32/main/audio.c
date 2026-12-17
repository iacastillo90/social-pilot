#include "audio.h"

#include <string.h>

#include "driver/i2s_std.h"
#include "esp_afe_sr_iface.h"
#include "esp_timer.h"
#include "esp_afe_sr_models.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_wn_iface.h"
#include "esp_wn_models.h"
#include "freertos/FreeRTOS.h"
#include "freertos/stream_buffer.h"
#include "freertos/task.h"
#include "model_path.h"
#include "proto.h"
#include "sdkconfig.h"

static const char *TAG = "audio";

#define PLAY_BUFFER_BYTES (128 * 1024) /* ~3 s a 22050 Hz, en PSRAM */
#define REF_BUFFER_BYTES (16 * 1024)   /* ~0,5 s de referencia a 16 kHz */
#define SPEAKER_CHUNK 1024

static i2s_chan_handle_t s_rx, s_tx;
static const esp_afe_sr_iface_t *s_afe;
static esp_afe_sr_data_t *s_afe_data;
static StreamBufferHandle_t s_play, s_ref;
static sp_wake_cb_t s_on_wake;
static sp_frame_cb_t s_on_frame;
static volatile bool s_streaming;
static volatile bool s_flush;
static volatile bool s_playing;
static volatile int s_rate_req = 22050;
static int s_rate = 22050;
static int s_odd = -1; /* byte suelto entre dos paquetes de audio */
static volatile int64_t s_last_speech_us;
static volatile int s_volume = CONFIG_SP_VOLUME_DEFAULT;

static esp_err_t init_i2s(void)
{
    i2s_chan_config_t rx_chan = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    ESP_ERROR_CHECK(i2s_new_channel(&rx_chan, NULL, &s_rx));
    i2s_std_config_t rx = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(SP_MIC_SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO),
        .gpio_cfg =
            {
                .mclk = I2S_GPIO_UNUSED,
                .bclk = CONFIG_SP_MIC_BCLK,
                .ws = CONFIG_SP_MIC_WS,
                .dout = I2S_GPIO_UNUSED,
                .din = CONFIG_SP_MIC_DIN,
            },
    };
    rx.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT; /* INMP441 con L/R a GND */
    ESP_ERROR_CHECK(i2s_channel_init_std_mode(s_rx, &rx));
    ESP_ERROR_CHECK(i2s_channel_enable(s_rx));

    i2s_chan_config_t tx_chan = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_1, I2S_ROLE_MASTER);
    tx_chan.auto_clear = true; /* sin datos, silencio */
    ESP_ERROR_CHECK(i2s_new_channel(&tx_chan, &s_tx, NULL));
    i2s_std_config_t tx = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(22050),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO),
        .gpio_cfg =
            {
                .mclk = I2S_GPIO_UNUSED,
                .bclk = CONFIG_SP_SPK_BCLK,
                .ws = CONFIG_SP_SPK_WS,
                .dout = CONFIG_SP_SPK_DOUT,
                .din = I2S_GPIO_UNUSED,
            },
    };
    ESP_ERROR_CHECK(i2s_channel_init_std_mode(s_tx, &tx));
    ESP_ERROR_CHECK(i2s_channel_enable(s_tx));
    return ESP_OK;
}

static esp_err_t init_afe(void)
{
    srmodel_list_t *models = esp_srmodel_init("model");
    afe_config_t cfg = AFE_CONFIG_DEFAULT();
    cfg.aec_init = true;
    cfg.se_init = false; /* un solo micrófono: no hay beamforming */
    cfg.vad_init = true;
    cfg.wakenet_init = models != NULL;
    cfg.voice_communication_init = false;
    cfg.wakenet_model_name = models ? esp_srmodel_filter(models, ESP_WN_PREFIX, NULL) : NULL;
    cfg.pcm_config.total_ch_num = 2;
    cfg.pcm_config.mic_num = 1;
    cfg.pcm_config.ref_num = 1;
    cfg.pcm_config.sample_rate = SP_MIC_SAMPLE_RATE;
    if (!cfg.wakenet_model_name) ESP_LOGW(TAG, "Sin modelo de palabra de activación: solo el botón inicia la conversación");
    else ESP_LOGI(TAG, "Palabra de activación: %s", cfg.wakenet_model_name);

    s_afe = &ESP_AFE_SR_HANDLE;
    s_afe_data = s_afe->create_from_config(&cfg);
    return s_afe_data ? ESP_OK : ESP_FAIL;
}

/* Micrófono + referencia → AFE. */
static void feed_task(void *arg)
{
    (void)arg;
    const int chunk = s_afe->get_feed_chunksize(s_afe_data);
    int32_t *raw = heap_caps_malloc(chunk * sizeof(int32_t), MALLOC_CAP_INTERNAL);
    int16_t *mic = heap_caps_malloc(chunk * sizeof(int16_t), MALLOC_CAP_INTERNAL);
    int16_t *ref = heap_caps_calloc(chunk, sizeof(int16_t), MALLOC_CAP_INTERNAL);
    int16_t *mr = heap_caps_malloc(chunk * 2 * sizeof(int16_t), MALLOC_CAP_INTERNAL);
    configASSERT(raw && mic && ref && mr);
    for (;;) {
        size_t got = 0;
        if (i2s_channel_read(s_rx, raw, chunk * sizeof(int32_t), &got, portMAX_DELAY) != ESP_OK) continue;
        const size_t samples = got / sizeof(int32_t);
        sp_pcm32_to_pcm16(raw, mic, samples, CONFIG_SP_MIC_SHIFT);
        for (size_t i = samples; i < (size_t)chunk; i++) mic[i] = 0;
        size_t ref_bytes = xStreamBufferReceive(s_ref, ref, chunk * sizeof(int16_t), 0);
        memset((uint8_t *)ref + ref_bytes, 0, chunk * sizeof(int16_t) - ref_bytes);
        sp_interleave_mr(mic, ref, mr, chunk);
        s_afe->feed(s_afe_data, mr);
    }
}

/* AFE → palabra de activación y audio limpio para el servidor. */
static void fetch_task(void *arg)
{
    (void)arg;
    for (;;) {
        afe_fetch_result_t *res = s_afe->fetch(s_afe_data);
        if (!res || res->ret_value == ESP_FAIL) continue;
        if (res->wakeup_state == WAKENET_DETECTED && s_on_wake) s_on_wake();
        if (res->vad_state == AFE_VAD_SPEECH) s_last_speech_us = esp_timer_get_time();
        if (s_streaming && s_on_frame && res->data && res->data_size > 0) {
            s_on_frame(res->data, res->data_size / sizeof(int16_t));
        }
    }
}

/* Buffer de reproducción → parlante, y una copia a 16 kHz como referencia del eco. */
static void speaker_task(void *arg)
{
    (void)arg;
    int16_t *buf = heap_caps_malloc(SPEAKER_CHUNK, MALLOC_CAP_INTERNAL);
    int16_t *down = heap_caps_malloc(SPEAKER_CHUNK, MALLOC_CAP_INTERNAL);
    configASSERT(buf && down);
    double phase = 0;
    for (;;) {
        if (s_flush) {
            uint8_t sink[256];
            while (xStreamBufferReceive(s_play, sink, sizeof sink, 0) > 0) {
            }
            xStreamBufferReset(s_ref);
            s_flush = false;
            s_playing = false;
        }
        if (s_rate_req != s_rate && xStreamBufferIsEmpty(s_play)) {
            i2s_std_clk_config_t clk = I2S_STD_CLK_DEFAULT_CONFIG(s_rate_req);
            i2s_channel_disable(s_tx);
            i2s_channel_reconfig_std_clock(s_tx, &clk);
            i2s_channel_enable(s_tx);
            s_rate = s_rate_req;
            phase = 0;
        }
        size_t n = xStreamBufferReceive(s_play, buf, SPEAKER_CHUNK, pdMS_TO_TICKS(30));
        if (n < 2) {
            s_playing = false;
            continue;
        }
        n &= ~(size_t)1;
        s_playing = true;
        /* Volumen antes del parlante y de la referencia: el eco que hay que cancelar es lo que suena. */
        sp_pcm16_apply_gain(buf, n / 2, sp_volume_gain_q15(s_volume));
        size_t written = 0;
        i2s_channel_write(s_tx, buf, n, &written, portMAX_DELAY);
        size_t m = sp_resample_linear(buf, n / 2, s_rate, down, SPEAKER_CHUNK / 2, SP_MIC_SAMPLE_RATE, &phase);
        xStreamBufferSend(s_ref, down, m * sizeof(int16_t), 0);
    }
}

esp_err_t sp_audio_init(sp_wake_cb_t on_wake, sp_frame_cb_t on_frame)
{
    s_on_wake = on_wake;
    s_on_frame = on_frame;
    s_play = xStreamBufferCreateWithCaps(PLAY_BUFFER_BYTES, 1, MALLOC_CAP_SPIRAM);
    s_ref = xStreamBufferCreateWithCaps(REF_BUFFER_BYTES, 1, MALLOC_CAP_INTERNAL);
    if (!s_play || !s_ref) return ESP_ERR_NO_MEM;
    ESP_ERROR_CHECK(init_i2s());
    esp_err_t err = init_afe();
    if (err != ESP_OK) return err;
    xTaskCreatePinnedToCore(feed_task, "afe_feed", 6 * 1024, NULL, 8, NULL, 0);
    xTaskCreatePinnedToCore(fetch_task, "afe_fetch", 6 * 1024, NULL, 7, NULL, 1);
    xTaskCreatePinnedToCore(speaker_task, "speaker", 4 * 1024, NULL, 9, NULL, 1);
    return ESP_OK;
}

void sp_audio_set_streaming(bool on)
{
    s_streaming = on;
}

void sp_audio_play_begin(int sample_rate)
{
    if (sample_rate >= 8000 && sample_rate <= 48000) s_rate_req = sample_rate;
    s_odd = -1;
}

void sp_audio_play_write(const uint8_t *data, size_t len)
{
    if (!len) return;
    if (s_odd >= 0) {
        uint8_t pair[2] = {(uint8_t)s_odd, data[0]};
        xStreamBufferSend(s_play, pair, 2, pdMS_TO_TICKS(2000));
        data++;
        len--;
        s_odd = -1;
    }
    if (len & 1) {
        s_odd = data[len - 1];
        len--;
    }
    while (len > 0) {
        size_t sent = xStreamBufferSend(s_play, data, len, pdMS_TO_TICKS(2000));
        if (sent == 0) break; /* el parlante no avanza: se descarta en vez de colgar la conexión */
        data += sent;
        len -= sent;
    }
}

void sp_audio_play_stop(void)
{
    s_odd = -1;
    s_flush = true;
}

bool sp_audio_playing(void)
{
    return s_playing || !xStreamBufferIsEmpty(s_play);
}

int64_t sp_audio_last_speech_us(void)
{
    return s_last_speech_us;
}

void sp_audio_set_volume(int level)
{
    s_volume = level < 0 ? 0 : (level > 100 ? 100 : level);
}

int sp_audio_volume(void)
{
    return s_volume;
}

void sp_audio_chime(void)
{
    /* Unos 0,9 s a 16 kHz. Respeta el volumen: con 0 solo avisan las luces y la pantalla. */
    const size_t cap = SP_MIC_SAMPLE_RATE;
    int16_t *pcm = heap_caps_malloc(cap * sizeof(int16_t), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!pcm) return;
    const size_t n = sp_chime_render(pcm, cap, SP_MIC_SAMPLE_RATE);
    sp_audio_play_begin(SP_MIC_SAMPLE_RATE);
    sp_audio_play_write((const uint8_t *)pcm, n * sizeof(int16_t));
    heap_caps_free(pcm);
}
