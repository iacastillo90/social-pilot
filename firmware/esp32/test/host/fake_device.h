#pragma once
/*
 * Equipo simulado: la lógica real del firmware (app_logic, voice_rx, play_queue, reminders,
 * ui_model, face, proto) con dobles de lo que la rodea: reloj, red, micrófono, parlante, botones
 * y NVS. El tiempo solo avanza con `fd_run_to`, de a 1 ms, así que todo es repetible.
 *
 * Es un modelo, no una placa: no hay cancelación de eco, palabra de activación, acústica, Wi-Fi
 * ni reparto de CPU entre tareas. "Hi ESP" es una llamada a `fd_wake`.
 */
#include "app_logic.h"
#include "play_queue.h"
#include "sp_limits.h"
#include "voice_rx.h"

/* Buffer de envío de TCP en lwIP (LWIP_TCP_SND_BUF_DEFAULT): lo que se puede mandar sin red. */
#define FD_TCP_SND_BUF 5760
#define FD_MIC_FRAME 512 /* muestras que entrega el AFE de una vez: 32 ms */
#define FD_WIRE_MAX 64

typedef struct {
    void *ctx;
    void (*connect)(void *ctx);  /* el equipo quiere conectarse: responder con fd_connected o fd_connect_failed */
    void (*closed)(void *ctx);   /* el equipo dio por perdida la conexión */
    void (*ping)(void *ctx);
    void (*text)(void *ctx, const char *json, int len);
    void (*audio)(void *ctx, const int16_t *pcm, size_t samples);
    void (*speaker)(void *ctx, const int16_t *pcm, size_t samples, int rate); /* lo que sale por el parlante en 1 ms */
    void (*ui)(void *ctx);
    void (*saved)(void *ctx, const char *what);
    void (*log)(void *ctx, bool warning, const char *message);
} fd_hooks_t;

typedef struct {
    const char *token, *device_id, *firmware;
    int followup_ms;
    bool display;
    int leds;
    int64_t start_ms; /* cuándo se enciende */
} fd_config_t;

typedef struct {
    bool binary;
    size_t len;
    uint8_t *data;
} fd_wire_t;

typedef struct {
    fd_hooks_t on;
    fd_config_t cfg;
    sp_app_t app;
    sp_rx_t rx;
    char *rx_text;
    int64_t ms;

    /* Reloj de pared: vuelve a cero al apagarse. */
    int64_t wall_base_s;

    /* NVS: sobrevive a fd_reboot. */
    int nvs_volume, nvs_brightness;
    sp_reminders_t nvs_reminders;
    int resets;

    /* Cola de eventos de la tarea principal. */
    struct { int kind; sp_button_event_t button; sp_vc_event_t voice; } events[SP_EVENT_QUEUE];
    int ev_first, ev_count, ev_lost;
    int64_t next_tick_ms;

    /* Red y cliente WebSocket. */
    bool link;
    enum { FD_WAITING = 0, FD_CONNECTING, FD_OPEN } conn;
    int64_t reconnect_at_ms, last_ping_ms, waiting_pong_since_ms;
    int reconnect_ms;
    bool was_online;
    fd_wire_t wire[FD_WIRE_MAX]; /* mandado con la red caída: espera en el buffer de TCP */
    int wire_count;
    size_t wire_bytes;

    /* Micrófono. */
    bool streaming;
    int16_t *mic;
    size_t mic_len, mic_cap;
    int64_t next_mic_ms;
    int64_t last_speech_us;
    fd_wire_t text[SP_TEXT_QUEUE]; /* mensajes que esperan salir, antes que el micrófono */
    int text_count;
    uint8_t *txq; /* bloques que esperan salir */
    size_t txq_len;
    int64_t tx_blocked_since_ms;
    int mic_sent, mic_lost;

    /* Parlante. */
    int volume, brightness;
    uint8_t *play_mem;
    sp_pq_t play;
    sp_pq_writer_t voice;
    uint32_t spk_gen;
    int rate;
    int16_t chunk[SP_SPEAKER_CHUNK / 2];
    size_t chunk_len, chunk_at;
    int wait_rate;           /* cambio de frecuencia en curso */
    int64_t idle_since_ms;
    int16_t dma[SP_DMA_DESCS * SP_DMA_FRAMES];
    bool dma_silence[SP_DMA_DESCS * SP_DMA_FRAMES];
    size_t dma_first, dma_len;
    double dac_phase;

    /* Luces, pantalla y botones. */
    sp_ui_mode_t mode;
    bool bell, display_on;
    bool pressed[SP_BTN_COUNT];
    sp_button_state_t buttons[SP_BTN_COUNT];
} fd_t;

void fd_init(fd_t *d, const fd_config_t *cfg, const fd_hooks_t *hooks);
void fd_free(fd_t *d);
/* Se corta la luz y vuelve: queda solo lo que estaba en NVS. */
void fd_reboot(fd_t *d);
void fd_run_to(fd_t *d, int64_t ms);

void fd_link(fd_t *d, bool up);
void fd_connected(fd_t *d);
void fd_connect_failed(fd_t *d);
/* El servidor cerró la conexión (o llegó un RST). */
void fd_disconnected(fd_t *d);
void fd_pong(fd_t *d);
void fd_frame(fd_t *d, uint8_t op, bool fin, size_t total, size_t offset, const uint8_t *data, size_t len);

void fd_wake(fd_t *d);
void fd_press(fd_t *d, int button, bool pressed);
void fd_mic(fd_t *d, const int16_t *pcm, size_t samples);

void fd_leds(const fd_t *d, sp_rgb_t *out);
void fd_screen(const fd_t *d, uint8_t *fb);
