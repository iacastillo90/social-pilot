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
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "model_path.h"
#include "play_queue.h"
#include "proto.h"
#include "sdkconfig.h"

static const char *TAG = "audio";

/* ~12 s a 22050 Hz, en PSRAM. El servidor adelanta ~0,4 s; el resto es para uno viejo, que manda la
 * respuesta entera de golpe. Si aun así no entra, se pierde el final: nunca se espera. */
#define PLAY_BUFFER_BYTES (512 * 1024)
#define REF_BUFFER_BYTES (16 * 1024)   /* ~0,5 s de referencia a 16 kHz */
#define SPEAKER_CHUNK 1024
#define SPEAKER_IDLE_MS 30
#define DMA_DESCS 6
#define DMA_FRAMES 240 /* 6 × 240 muestras: ~65 ms a 22050 Hz ya entregados al I2S */

static i2s_chan_handle_t s_rx, s_tx;
static const esp_afe_sr_iface_t *s_afe;
static esp_afe_sr_data_t *s_afe_data;
static sp_wake_cb_t s_on_wake;
static sp_frame_cb_t s_on_frame;
static volatile bool s_streaming;
/* Cada cola va con su mutex, que solo se retiene para copiar memoria: quien lo pide no espera al parlante. */
static SemaphoreHandle_t s_play_lock, s_ref_lock;
static sp_pq_t s_play, s_ref;
static sp_pq_writer_t s_voice; /* audio del servidor; lo protege s_play_lock */
static TaskHandle_t s_speaker;
static int s_rate = 22050;        /* solo la tarea del parlante */
static int64_t s_last_write_us;   /* ídem: última entrega al I2S */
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
    tx_chan.dma_desc_num = DMA_DESCS;
    tx_chan.dma_frame_num = DMA_FRAMES;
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
        sp_pq_chunk_t info;
        xSemaphoreTake(s_ref_lock, portMAX_DELAY);
        const size_t ref_bytes = sp_pq_read(&s_ref, (uint8_t *)ref, chunk * sizeof(int16_t), &info);
        xSemaphoreGive(s_ref_lock);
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

/* Cuánto le falta sonar, como mucho, a lo que ya se entregó al I2S. */
static int dma_pending_ms(void)
{
    const int total = DMA_DESCS * DMA_FRAMES * 1000 / s_rate + 1;
    const int64_t since = (esp_timer_get_time() - s_last_write_us) / 1000;
    return since >= total ? 0 : total - (int)since;
}

/* Vacía el I2S y lo deja a `rate`. Al rehabilitarlo, el driver vuelve a emitir lo que quedó en sus
 * buffers: por eso se pisan antes con silencio. */
static void restart_tx(int rate)
{
    static const uint8_t silence[256];
    size_t loaded = 0;
    i2s_channel_disable(s_tx);
    if (rate != s_rate) {
        i2s_std_clk_config_t clk = I2S_STD_CLK_DEFAULT_CONFIG(rate);
        i2s_channel_reconfig_std_clock(s_tx, &clk);
        s_rate = rate;
    }
    do {
        if (i2s_channel_preload_data(s_tx, silence, sizeof silence, &loaded) != ESP_OK) break;
    } while (loaded == sizeof silence);
    i2s_channel_enable(s_tx);
}

static bool play_cut_since(uint32_t gen)
{
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    const bool cut = s_play.gen != gen;
    xSemaphoreGive(s_play_lock);
    return cut;
}

/* Cola de reproducción → parlante, y una copia a 16 kHz como referencia del eco. */
static void speaker_task(void *arg)
{
    (void)arg;
    int16_t *buf = heap_caps_malloc(SPEAKER_CHUNK, MALLOC_CAP_INTERNAL);
    int16_t *down = heap_caps_malloc(SPEAKER_CHUNK, MALLOC_CAP_INTERNAL);
    configASSERT(buf && down);
    double phase = 0;
    uint32_t gen = 0;
    for (;;) {
        sp_pq_chunk_t chunk;
        xSemaphoreTake(s_play_lock, portMAX_DELAY);
        const size_t n = sp_pq_read(&s_play, (uint8_t *)buf, SPEAKER_CHUNK, &chunk);
        xSemaphoreGive(s_play_lock);
        if (chunk.gen != gen) {
            /* Hubo un corte: lo viejo puede seguir en el I2S y en la referencia, pero no en la cola. */
            gen = chunk.gen;
            if (dma_pending_ms() > 0) restart_tx(s_rate);
            xSemaphoreTake(s_ref_lock, portMAX_DELAY);
            sp_pq_stop(&s_ref);
            xSemaphoreGive(s_ref_lock);
            s_last_write_us = 0;
            phase = 0;
        }
        if (n == 0) {
            if (ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(SPEAKER_IDLE_MS)) == 0) {
                xSemaphoreTake(s_play_lock, portMAX_DELAY);
                sp_pq_idle(&s_play);
                xSemaphoreGive(s_play_lock);
            }
            continue;
        }
        if (chunk.rate != s_rate) {
            const int wait = dma_pending_ms(); /* que termine lo anterior a su frecuencia */
            if (wait > 0) vTaskDelay(pdMS_TO_TICKS(wait));
            if (play_cut_since(gen)) continue;
            restart_tx(chunk.rate);
            phase = 0;
        }
        /* Volumen antes del parlante y de la referencia: el eco que hay que cancelar es lo que suena. */
        sp_pcm16_apply_gain(buf, n / 2, sp_volume_gain_q15(s_volume));
        size_t written = 0;
        i2s_channel_write(s_tx, buf, n, &written, portMAX_DELAY);
        s_last_write_us = esp_timer_get_time();
        const size_t m = sp_resample_linear(buf, n / 2, s_rate, down, SPEAKER_CHUNK / 2, SP_MIC_SAMPLE_RATE, &phase);
        sp_pq_writer_t ref;
        xSemaphoreTake(s_ref_lock, portMAX_DELAY);
        sp_pq_begin(&s_ref, &ref, SP_MIC_SAMPLE_RATE);
        sp_pq_write(&s_ref, &ref, (const uint8_t *)down, m * sizeof(int16_t));
        xSemaphoreGive(s_ref_lock);
    }
}

esp_err_t sp_audio_init(sp_wake_cb_t on_wake, sp_frame_cb_t on_frame)
{
    s_on_wake = on_wake;
    s_on_frame = on_frame;
    s_play_lock = xSemaphoreCreateMutex();
    s_ref_lock = xSemaphoreCreateMutex();
    uint8_t *play = heap_caps_malloc(PLAY_BUFFER_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    uint8_t *ref = heap_caps_malloc(REF_BUFFER_BYTES, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!s_play_lock || !s_ref_lock || !play || !ref) return ESP_ERR_NO_MEM;
    sp_pq_init(&s_play, play, PLAY_BUFFER_BYTES);
    sp_pq_init(&s_ref, ref, REF_BUFFER_BYTES);
    ESP_ERROR_CHECK(init_i2s());
    esp_err_t err = init_afe();
    if (err != ESP_OK) return err;
    xTaskCreatePinnedToCore(feed_task, "afe_feed", 6 * 1024, NULL, 8, NULL, 0);
    xTaskCreatePinnedToCore(fetch_task, "afe_fetch", 6 * 1024, NULL, 7, NULL, 1);
    xTaskCreatePinnedToCore(speaker_task, "speaker", 4 * 1024, NULL, 9, &s_speaker, 1);
    return ESP_OK;
}

void sp_audio_set_streaming(bool on)
{
    s_streaming = on;
}

void sp_audio_play_begin(int sample_rate)
{
    if (sample_rate < 8000 || sample_rate > 48000) sample_rate = 22050;
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    const size_t dropped = s_voice.dropped;
    sp_pq_begin(&s_play, &s_voice, sample_rate);
    xSemaphoreGive(s_play_lock);
    if (dropped) ESP_LOGW(TAG, "La respuesta anterior perdió %u bytes de audio", (unsigned)dropped);
}

void sp_audio_play_write(const uint8_t *data, size_t len)
{
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    const bool was_full = s_voice.dropped > 0;
    const bool fits = sp_pq_write(&s_play, &s_voice, data, len);
    xSemaphoreGive(s_play_lock);
    xTaskNotifyGive(s_speaker);
    if (!fits && !was_full) ESP_LOGW(TAG, "Cola del parlante llena: se descarta el resto de la respuesta");
}

void sp_audio_play_stop(void)
{
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    sp_pq_stop(&s_play);
    xSemaphoreGive(s_play_lock);
    xTaskNotifyGive(s_speaker);
}

bool sp_audio_playing(void)
{
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    const bool playing = sp_pq_playing(&s_play);
    xSemaphoreGive(s_play_lock);
    return playing;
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
    /* Con su propio escritor y en una sola copia (32 KB): no se mezcla con la voz que esté llegando. */
    sp_pq_writer_t chime;
    xSemaphoreTake(s_play_lock, portMAX_DELAY);
    sp_pq_begin(&s_play, &chime, SP_MIC_SAMPLE_RATE);
    sp_pq_write(&s_play, &chime, (const uint8_t *)pcm, n * sizeof(int16_t));
    xSemaphoreGive(s_play_lock);
    xTaskNotifyGive(s_speaker);
    heap_caps_free(pcm);
}
