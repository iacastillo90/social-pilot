#include "fake_device.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { EV_WAKE = 1, EV_BUTTON, EV_VOICE };

static void *must(void *p)
{
    if (!p) abort();
    return p;
}

/* ---- Cola de eventos ---- */

static void post(fd_t *d, int kind, sp_button_event_t button, const sp_vc_event_t *voice)
{
    if (d->ev_count == SP_EVENT_QUEUE) { /* xQueueSend sin espera: se pierde */
        d->ev_lost++;
        return;
    }
    const int at = (d->ev_first + d->ev_count++) % SP_EVENT_QUEUE;
    d->events[at].kind = kind;
    d->events[at].button = button;
    if (voice) d->events[at].voice = *voice;
}

static void emit(fd_t *d, sp_vc_event_type_t type)
{
    const sp_vc_event_t ev = {.type = type, .state = SP_STATE_UNKNOWN};
    post(d, EV_VOICE, SP_BTN_NONE, &ev);
}

/* ---- Parlante (audio.c: speaker_task y el DMA del I2S) ---- */

static void play_begin(fd_t *d, int rate)
{
    if (rate < 8000 || rate > 48000) rate = 22050;
    sp_pq_begin(&d->play, &d->voice, rate);
}

static void play_stop(fd_t *d)
{
    sp_pq_stop(&d->play);
}

static size_t dma_free(const fd_t *d)
{
    return SP_DMA_DESCS * SP_DMA_FRAMES - d->dma_len;
}

static void dma_put(fd_t *d, int16_t sample, bool silence)
{
    const size_t cap = SP_DMA_DESCS * SP_DMA_FRAMES;
    const size_t at = (d->dma_first + d->dma_len++) % cap;
    d->dma[at] = sample;
    d->dma_silence[at] = silence;
}

/* restart_tx: tira lo que quedaba y llena el DMA de silencio. */
static void restart_tx(fd_t *d, int rate)
{
    d->dma_len = 0;
    d->rate = rate;
    while (dma_free(d)) dma_put(d, 0, true);
}

static void speaker_step(fd_t *d)
{
    for (;;) {
        while (d->chunk_at < d->chunk_len && dma_free(d)) dma_put(d, d->chunk[d->chunk_at++], false);
        if (d->chunk_at < d->chunk_len) return; /* i2s_channel_write espera lugar */
        if (d->wait_rate) {
            if (d->play.gen == d->spk_gen && d->dma_len) return; /* que termine lo anterior a su frecuencia */
            if (d->play.gen == d->spk_gen) {
                restart_tx(d, d->wait_rate);
                d->wait_rate = 0;
                d->chunk_at = 0;
                continue;
            }
            d->wait_rate = 0;
        }
        sp_pq_chunk_t info;
        const size_t n = sp_pq_read(&d->play, (uint8_t *)d->chunk, sizeof d->chunk, &info);
        d->chunk_at = d->chunk_len = 0;
        if (info.gen != d->spk_gen) {
            d->spk_gen = info.gen;
            if (d->dma_len) restart_tx(d, d->rate);
        }
        if (n == 0) {
            if (d->idle_since_ms < 0) d->idle_since_ms = d->ms;
            if (d->ms - d->idle_since_ms >= SP_SPEAKER_IDLE_MS) {
                sp_pq_idle(&d->play);
                d->idle_since_ms = d->ms;
            }
            return;
        }
        d->idle_since_ms = -1;
        sp_pcm16_apply_gain(d->chunk, n / 2, sp_volume_gain_q15(d->volume));
        d->chunk_len = n / 2;
        if (info.rate != d->rate) {
            d->wait_rate = info.rate;
            d->chunk_at = d->chunk_len; /* no entra al DMA hasta cambiar la frecuencia */
            if (d->dma_len) return;
            restart_tx(d, info.rate);
            d->wait_rate = 0;
            d->chunk_at = 0;
        }
    }
}

/* Un milisegundo de sonido. */
static void dac_step(fd_t *d)
{
    d->dac_phase += d->rate / 1000.0;
    size_t want = (size_t)d->dac_phase;
    d->dac_phase -= (double)want;
    int16_t out[64];
    size_t n = 0;
    bool audible = false;
    while (want-- && d->dma_len && n < sizeof out / sizeof out[0]) {
        audible |= !d->dma_silence[d->dma_first];
        out[n++] = d->dma[d->dma_first];
        d->dma_first = (d->dma_first + 1) % (SP_DMA_DESCS * SP_DMA_FRAMES);
        d->dma_len--;
    }
    if (audible && d->on.speaker) d->on.speaker(d->on.ctx, out, n, d->rate);
}

/* ---- Red (esp_websocket_client sobre TCP) ---- */

static void drop_wire(fd_t *d)
{
    for (int i = 0; i < d->wire_count; i++) free(d->wire[i].data);
    d->wire_count = 0;
    d->wire_bytes = 0;
}

static void drop_texts(fd_t *d)
{
    for (int i = 0; i < d->text_count; i++) free(d->text[i].data);
    d->text_count = 0;
}

static void went_offline(fd_t *d, bool tell)
{
    drop_wire(d);
    drop_texts(d);
    d->txq_len = 0;
    d->tx_blocked_since_ms = -1;
    d->conn = FD_WAITING;
    d->reconnect_at_ms = d->ms + d->reconnect_ms;
    if (d->was_online) play_stop(d);
    d->was_online = false;
    emit(d, SP_VC_DISCONNECTED);
    if (tell && d->on.closed) d->on.closed(d->on.ctx);
}

static void deliver(fd_t *d, bool binary, const uint8_t *data, size_t len)
{
    if (binary) d->on.audio(d->on.ctx, (const int16_t *)(const void *)data, len / 2);
    else d->on.text(d->on.ctx, (const char *)data, (int)len);
}

/* false si no entra en el buffer de TCP. */
static bool wire_put(fd_t *d, bool binary, const uint8_t *data, size_t len)
{
    if (d->link) {
        deliver(d, binary, data, len);
        return true;
    }
    if (d->wire_count == FD_WIRE_MAX || d->wire_bytes >= FD_TCP_SND_BUF) return false;
    fd_wire_t *w = &d->wire[d->wire_count++];
    w->binary = binary;
    w->len = len;
    w->data = must(malloc(len ? len : 1));
    memcpy(w->data, data, len);
    d->wire_bytes += len;
    return true;
}

static void net_step(fd_t *d)
{
    if (d->conn == FD_WAITING && d->ms >= d->reconnect_at_ms) {
        d->conn = FD_CONNECTING;
        d->on.connect(d->on.ctx);
        return;
    }
    if (d->conn != FD_OPEN) return;
    if (d->ms - d->last_ping_ms > SP_WS_PING_S * 1000) {
        d->last_ping_ms = d->ms;
        if (d->waiting_pong_since_ms < 0) d->waiting_pong_since_ms = d->ms;
        if (d->link && d->on.ping) d->on.ping(d->on.ctx);
    }
    if (d->waiting_pong_since_ms >= 0 && d->ms - d->waiting_pong_since_ms > SP_WS_PONG_TIMEOUT_S * 1000) {
        d->on.log(d->on.ctx, true, "Sin respuesta del servidor: conexión perdida");
        went_offline(d, true);
    }
}

/* Lo que manda tx_task (voice_client.c): primero los mensajes. Un envío que no entra en `SP_TX_TIMEOUT_MS` hace que
 * esp_websocket_client 1.9.0 corte la conexión (esp_websocket_client_send_with_exact_opcode). */
static bool send_or_wait(fd_t *d, bool binary, const uint8_t *data, size_t len)
{
    if (wire_put(d, binary, data, len)) {
        d->tx_blocked_since_ms = -1;
        return true;
    }
    if (d->tx_blocked_since_ms < 0) d->tx_blocked_since_ms = d->ms;
    if (d->ms - d->tx_blocked_since_ms >= SP_TX_TIMEOUT_MS) {
        d->on.log(d->on.ctx, true, "No pude mandar: el cliente corta la conexión");
        went_offline(d, true);
    }
    return false;
}

static void tx_step(fd_t *d)
{
    while (d->conn == FD_OPEN && d->text_count) {
        if (!send_or_wait(d, false, d->text[0].data, d->text[0].len)) return;
        free(d->text[0].data);
        memmove(d->text, d->text + 1, sizeof d->text[0] * (size_t)--d->text_count);
    }
    const size_t block = FD_MIC_FRAME * 2;
    while (d->conn == FD_OPEN && d->txq_len) {
        const size_t n = d->txq_len < block ? d->txq_len : block;
        if (!send_or_wait(d, true, d->txq, n)) return;
        d->mic_sent++;
        d->txq_len -= n;
        memmove(d->txq, d->txq + n, d->txq_len);
    }
}

void fd_link(fd_t *d, bool up)
{
    d->link = up;
    if (!up) return;
    for (int i = 0; i < d->wire_count; i++) deliver(d, d->wire[i].binary, d->wire[i].data, d->wire[i].len);
    drop_wire(d);
}

void fd_connected(fd_t *d)
{
    d->conn = FD_OPEN;
    d->was_online = true;
    d->last_ping_ms = d->ms;
    d->waiting_pong_since_ms = -1;
    sp_rx_reset(&d->rx);
    emit(d, SP_VC_CONNECTED);
}

void fd_connect_failed(fd_t *d)
{
    went_offline(d, false);
}

void fd_disconnected(fd_t *d)
{
    if (d->conn == FD_OPEN) went_offline(d, false);
}

void fd_pong(fd_t *d)
{
    d->waiting_pong_since_ms = -1;
}

void fd_frame(fd_t *d, uint8_t op, bool fin, size_t total, size_t offset, const uint8_t *data, size_t len)
{
    if (d->conn == FD_OPEN) sp_rx_frame(&d->rx, op, fin, total, offset, data, len);
}

/* ---- Micrófono ---- */

/* El detector de voz del AFE se reemplaza por uno de nivel: solo sirve para no cerrar la conversación. */
static bool loud(const int16_t *pcm, size_t n)
{
    double sum = 0;
    for (size_t i = 0; i < n; i++) sum += (double)pcm[i] * pcm[i];
    return sqrt(sum / (double)n) > 200; /* unos -44 dBFS */
}

static void mic_step(fd_t *d)
{
    if (d->ms < d->next_mic_ms) return;
    d->next_mic_ms += FD_MIC_FRAME * 1000 / SP_MIC_SAMPLE_RATE;
    int16_t frame[FD_MIC_FRAME] = {0};
    const size_t n = d->mic_len < FD_MIC_FRAME ? d->mic_len : FD_MIC_FRAME;
    if (n) {
        memcpy(frame, d->mic, n * 2);
        d->mic_len -= n;
        memmove(d->mic, d->mic + n, d->mic_len * 2);
    }
    if (loud(frame, FD_MIC_FRAME)) d->last_speech_us = d->ms * 1000;
    if (!d->streaming || d->conn != FD_OPEN) return;
    /* Sin cola propia, mientras un envío espera se pierde lo que sigue. */
    const size_t cap = SP_MIC_QUEUE_BYTES > sizeof frame ? SP_MIC_QUEUE_BYTES : sizeof frame;
    if (d->txq_len + sizeof frame > cap) {
        d->mic_lost++;
        return;
    }
    memcpy(d->txq + d->txq_len, frame, sizeof frame);
    d->txq_len += sizeof frame;
}

void fd_mic(fd_t *d, const int16_t *pcm, size_t samples)
{
    if (d->mic_len + samples > d->mic_cap) {
        d->mic_cap = (d->mic_len + samples) * 2;
        d->mic = must(realloc(d->mic, d->mic_cap * 2));
    }
    memcpy(d->mic + d->mic_len, pcm, samples * 2);
    d->mic_len += samples;
}

/* ---- Puertos de app_logic y voice_rx ---- */

static int64_t io_now(void *c) { return ((fd_t *)c)->ms * 1000; }
static int64_t io_wall(void *c) { fd_t *d = c; return d->wall_base_s + d->ms / 1000; }
static void io_set_wall(void *c, int64_t s) { fd_t *d = c; d->wall_base_s = s - d->ms / 1000; }
static void io_lock(void *c, bool take) { (void)c; (void)take; }
static void io_log(void *c, bool w, const char *m) { fd_t *d = c; d->on.log(d->on.ctx, w, m); }
static bool io_send_text(void *c, const char *json, int len)
{
    fd_t *d = c;
    if (d->conn != FD_OPEN || len <= 0 || d->text_count == SP_TEXT_QUEUE) return false;
    fd_wire_t *t = &d->text[d->text_count++];
    t->len = (size_t)len;
    t->data = must(malloc(t->len));
    memcpy(t->data, json, t->len);
    tx_step(d);
    return true;
}
static bool io_link_up(void *c) { return ((fd_t *)c)->link; }
static int io_rssi(void *c) { return ((fd_t *)c)->link ? -55 : 0; }
static void io_set_streaming(void *c, bool on)
{
    fd_t *d = c;
    d->streaming = on;
    d->txq_len = 0; /* lo que quedó de una conversación no se manda en otra */
}
static bool io_playing(void *c) { return sp_pq_playing(&((fd_t *)c)->play); }
static void io_play_stop(void *c) { play_stop(c); }
static void io_chime(void *c)
{
    fd_t *d = c;
    static int16_t pcm[SP_MIC_SAMPLE_RATE];
    const size_t n = sp_chime_render(pcm, SP_MIC_SAMPLE_RATE, SP_MIC_SAMPLE_RATE);
    sp_pq_writer_t chime;
    sp_pq_begin(&d->play, &chime, SP_MIC_SAMPLE_RATE);
    sp_pq_write(&d->play, &chime, (const uint8_t *)pcm, n * 2);
}
static int64_t io_last_speech(void *c) { return ((fd_t *)c)->last_speech_us; }
static void io_set_volume(void *c, int level) { ((fd_t *)c)->volume = level; }
static int io_volume(void *c) { return ((fd_t *)c)->volume; }
static void io_show(void *c, sp_ui_mode_t mode)
{
    fd_t *d = c;
    if (d->mode == mode) return;
    d->mode = mode;
    if (d->on.ui) d->on.ui(d->on.ctx);
}
static void io_set_bell(void *c, bool on)
{
    fd_t *d = c;
    if (d->bell == on) return;
    d->bell = on;
    if (d->on.ui) d->on.ui(d->on.ctx);
}
static void io_set_brightness(void *c, int level)
{
    fd_t *d = c;
    d->brightness = level;
    if (d->on.ui) d->on.ui(d->on.ctx);
}
static int io_brightness(void *c) { return ((fd_t *)c)->brightness; }
static bool io_has_display(void *c) { return ((fd_t *)c)->cfg.display; }
static void io_save_prefs(void *c, int volume, int brightness)
{
    fd_t *d = c;
    d->nvs_volume = volume;
    d->nvs_brightness = brightness;
    if (d->on.saved) d->on.saved(d->on.ctx, "prefs");
}
static bool io_save_reminders(void *c, const sp_reminders_t *r)
{
    fd_t *d = c;
    d->nvs_reminders = *r;
    if (d->on.saved) d->on.saved(d->on.ctx, "reminders");
    return true;
}
static void io_version_ok(void *c) { (void)c; }
static void io_factory_reset(void *c) { ((fd_t *)c)->resets++; }

static void rx_event(void *c, const sp_vc_event_t *ev)
{
    fd_t *d = c;
    if (ev->type == SP_VC_AUTH_OK) d->reconnect_ms = SP_RECONNECT_MS;
    if (ev->type == SP_VC_AUTH_ERROR) d->reconnect_ms = SP_RECONNECT_REJECTED_MS;
    post(d, EV_VOICE, SP_BTN_NONE, ev);
}
static void rx_reminders(void *c, const sp_reminder_t *items, int count, int64_t now)
{
    sp_app_on_reminders(&((fd_t *)c)->app, items, count, now);
}
static void rx_begin(void *c, int rate) { play_begin(c, rate); }
static void rx_write(void *c, const uint8_t *data, size_t len)
{
    fd_t *d = c;
    const bool was_full = d->voice.dropped > 0;
    if (!sp_pq_write(&d->play, &d->voice, data, len) && !was_full) {
        d->on.log(d->on.ctx, true, "Cola del parlante llena: se descarta el resto de la respuesta");
    }
}
static void rx_stop(void *c) { play_stop(c); }
static void rx_log(void *c, bool warning, const char *message, const char *detail)
{
    fd_t *d = c;
    char line[512];
    snprintf(line, sizeof line, "%s%s%s", message, detail ? ": " : "", detail ? detail : "");
    d->on.log(d->on.ctx, warning, line);
}

static void boot(fd_t *d)
{
    const sp_app_ports_t ports = {
        .ctx = d,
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
    const sp_rx_handlers_t handlers = {
        .ctx = d,
        .event = rx_event,
        .reminders = rx_reminders,
        .audio_begin = rx_begin,
        .audio_write = rx_write,
        .audio_stop = rx_stop,
        .log = rx_log,
    };
    const sp_app_config_t cfg = {
        .token = d->cfg.token, .device_id = d->cfg.device_id, .firmware = d->cfg.firmware, .followup_ms = d->cfg.followup_ms};
    d->volume = d->nvs_volume;
    d->brightness = d->nvs_brightness;
    d->mode = SP_UI_OFFLINE;
    d->bell = false;
    d->wall_base_s = -d->ms / 1000;
    d->ev_first = d->ev_count = 0;
    d->next_tick_ms = d->ms;
    d->next_mic_ms = d->ms + FD_MIC_FRAME * 1000 / SP_MIC_SAMPLE_RATE;
    d->mic_len = d->txq_len = 0;
    d->streaming = false;
    d->last_speech_us = 0;
    d->tx_blocked_since_ms = d->waiting_pong_since_ms = d->idle_since_ms = -1;
    d->reconnect_ms = SP_RECONNECT_MS;
    d->conn = FD_WAITING;
    d->was_online = false;
    d->reconnect_at_ms = d->ms;
    d->rate = 22050;
    d->dma_len = d->chunk_len = d->chunk_at = 0;
    d->wait_rate = 0;
    sp_pq_init(&d->play, d->play_mem, SP_PLAY_BUFFER_BYTES);
    d->spk_gen = d->play.gen;
    memset(&d->voice, 0, sizeof d->voice);
    memset(d->buttons, 0, sizeof d->buttons);
    memset(d->pressed, 0, sizeof d->pressed);
    drop_wire(d);
    drop_texts(d);
    sp_rx_init(&d->rx, &handlers, d->rx_text);
    sp_app_init(&d->app, &ports, &cfg, &d->nvs_reminders);
}

void fd_init(fd_t *d, const fd_config_t *cfg, const fd_hooks_t *hooks)
{
    memset(d, 0, sizeof *d);
    d->cfg = *cfg;
    d->on = *hooks;
    d->ms = cfg->start_ms;
    d->link = true;
    d->nvs_volume = 70;
    d->nvs_brightness = 100;
    sp_rem_init(&d->nvs_reminders);
    d->rx_text = must(malloc(SP_RX_MAX_TEXT));
    d->play_mem = must(malloc(SP_PLAY_BUFFER_BYTES));
    d->txq = must(malloc(SP_MIC_QUEUE_BYTES + FD_MIC_FRAME * 2));
    boot(d);
}

void fd_free(fd_t *d)
{
    drop_wire(d);
    drop_texts(d);
    free(d->rx_text);
    free(d->play_mem);
    free(d->txq);
    free(d->mic);
}

void fd_reboot(fd_t *d)
{
    boot(d);
    if (d->on.ui) d->on.ui(d->on.ctx);
}

void fd_wake(fd_t *d)
{
    post(d, EV_WAKE, SP_BTN_NONE, NULL);
}

void fd_press(fd_t *d, int button, bool pressed)
{
    d->pressed[button] = pressed;
}

static void main_step(fd_t *d)
{
    bool woke = false;
    while (d->ev_count) {
        const int at = d->ev_first;
        d->ev_first = (d->ev_first + 1) % SP_EVENT_QUEUE;
        d->ev_count--;
        const int kind = d->events[at].kind;
        if (kind == EV_WAKE) sp_app_on_wake(&d->app);
        if (kind == EV_BUTTON) sp_app_on_button(&d->app, d->events[at].button);
        if (kind == EV_VOICE) {
            const sp_vc_event_t ev = d->events[at].voice;
            sp_app_on_voice(&d->app, &ev);
        }
        sp_app_tick(&d->app);
        woke = true;
    }
    if (!woke && d->ms < d->next_tick_ms) return;
    if (!woke) sp_app_tick(&d->app);
    d->next_tick_ms = d->ms + SP_TICK_MS;
}

void fd_run_to(fd_t *d, int64_t ms)
{
    while (d->ms < ms) {
        d->ms++;
        if (d->ms % SP_BTN_TICK_MS == 0) {
            for (int i = 0; i < SP_BTN_COUNT; i++) {
                const sp_button_event_t e = sp_button_poll(&d->buttons[i], i, d->pressed[i]);
                if (e != SP_BTN_NONE) post(d, EV_BUTTON, e, NULL);
            }
        }
        net_step(d);
        main_step(d);
        mic_step(d);
        tx_step(d);
        speaker_step(d);
        dac_step(d);
    }
}

void fd_leds(const fd_t *d, sp_rgb_t *out)
{
    sp_leds_render(out, d->cfg.leds, d->mode, (uint32_t)d->ms, 60, d->brightness);
}

void fd_screen(const fd_t *d, uint8_t *fb)
{
    memset(fb, 0, SP_FACE_BYTES);
    if (d->cfg.display && d->brightness > 0) sp_face_render(fb, sp_face_for_mode(d->mode), (uint32_t)d->ms, d->bell);
}
