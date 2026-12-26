/*
 * El equipo simulado como proceso, para `corepack pnpm sim:device` (sim/device/process.ts). Lee una
 * orden por línea y responde con lo que hizo el equipo y una línea ".".
 *
 * Órdenes:  T ms          avanza el reloj hasta ms         L 0|1    red cortada o disponible
 *           C / X / D     conectado / no se pudo / cortado P        llegó un pong
 *           F op fin total desde hex   parte de un marco   M hex    micrófono, PCM16 a 16 kHz
 *           B botón 0|1   suelta o aprieta                 W        palabra de activación
 *           R             corte de luz                     Q        termina
 * Respuestas (todas con el momento en ms):
 *   connect, closed, ping, text JSON, audio HEX, speaker FRECUENCIA HEX, saved QUÉ, log i|w TEXTO,
 *   ui MODO CAMPANA BRILLO VOLUMEN R,G,B;… PANTALLA_HEX
 */
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "fake_device.h"

static fd_t s_dev;
static int16_t s_out[4096]; /* sonido seguido y a la misma frecuencia, para no escribir una línea por ms */
static size_t s_out_len;
static int s_out_rate;
static int64_t s_out_ms;

static void hex(const uint8_t *data, size_t len)
{
    static const char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < len; i++) {
        putchar(digits[data[i] >> 4]);
        putchar(digits[data[i] & 15]);
    }
}

/* En el lugar: cada par de letras pasa a un byte al principio de `s`. */
static size_t unhex(char *s)
{
    size_t n = 0;
    for (size_t i = 0; s[i] && s[i + 1] && s[i] != '\n'; i += 2) {
        const char pair[3] = {s[i], s[i + 1], 0};
        s[n++] = (char)strtoul(pair, NULL, 16);
    }
    return n;
}

static void flush_sound(void)
{
    if (!s_out_len) return;
    printf("%" PRId64 " speaker %d ", s_out_ms, s_out_rate);
    hex((const uint8_t *)s_out, s_out_len * 2);
    putchar('\n');
    s_out_len = 0;
}

static void begin(const char *what)
{
    flush_sound();
    printf("%" PRId64 " %s", s_dev.ms, what);
}

static void on_connect(void *c) { (void)c; begin("connect\n"); }
static void on_closed(void *c) { (void)c; begin("closed\n"); }
static void on_ping(void *c) { (void)c; begin("ping\n"); }
static void on_text(void *c, const char *json, int len) { (void)c; begin("text "); printf("%.*s\n", len, json); }
static void on_audio(void *c, const int16_t *pcm, size_t samples)
{
    (void)c;
    begin("audio ");
    hex((const uint8_t *)pcm, samples * 2);
    putchar('\n');
}
static void on_speaker(void *c, const int16_t *pcm, size_t samples, int rate)
{
    (void)c;
    static int64_t last;
    if (s_out_len && (rate != s_out_rate || s_dev.ms != last + 1 || s_out_len + samples > sizeof s_out / sizeof s_out[0])) flush_sound();
    if (!s_out_len) s_out_ms = s_dev.ms;
    s_out_rate = rate;
    memcpy(s_out + s_out_len, pcm, samples * 2);
    s_out_len += samples;
    last = s_dev.ms;
}
static void on_ui(void *c)
{
    (void)c;
    sp_rgb_t leds[64];
    uint8_t fb[SP_FACE_BYTES];
    fd_leds(&s_dev, leds);
    fd_screen(&s_dev, fb);
    begin("ui ");
    printf("%d %d %d %d ", s_dev.mode, s_dev.bell, s_dev.brightness, s_dev.volume);
    for (int i = 0; i < s_dev.cfg.leds; i++) printf("%s%d,%d,%d", i ? ";" : "", leds[i].r, leds[i].g, leds[i].b);
    putchar(' ');
    hex(fb, sizeof fb);
    putchar('\n');
}
static void on_saved(void *c, const char *what) { (void)c; begin("saved "); puts(what); }
static void on_log(void *c, bool warning, const char *m)
{
    (void)c;
    begin(warning ? "log w " : "log i ");
    for (; *m; m++) putchar(*m == '\n' || *m == '\r' ? ' ' : *m);
    putchar('\n');
}

int main(int argc, char **argv)
{
    if (argc != 6) {
        fprintf(stderr, "uso: sim_device id firmware pantalla(0|1) leds encendido_ms   (el token va en SIM_DEVICE_TOKEN)\n");
        return 2;
    }
    const char *token = getenv("SIM_DEVICE_TOKEN");
    const fd_config_t cfg = {.token = token ? token : "", .device_id = argv[1], .firmware = argv[2], .followup_ms = 8000,
                             .display = atoi(argv[3]) != 0, .leds = atoi(argv[4]),
                             .start_ms = strtoll(argv[5], NULL, 10)};
    if (cfg.leds < 1 || cfg.leds > 64) return 2;
    const fd_hooks_t hooks = {.connect = on_connect, .closed = on_closed, .ping = on_ping, .text = on_text, .audio = on_audio,
                              .speaker = on_speaker, .ui = on_ui, .saved = on_saved, .log = on_log};
    fd_init(&s_dev, &cfg, &hooks);
    static char line[4 * 1024 * 1024];
    while (fgets(line, sizeof line, stdin)) {
        char *arg = line[0] && line[1] == ' ' ? line + 2 : line + 1;
        int a = 0, b = 0;
        switch (line[0]) {
        case 'T': fd_run_to(&s_dev, strtoll(arg, NULL, 10)); break;
        case 'L': fd_link(&s_dev, arg[0] == '1'); break;
        case 'C': fd_connected(&s_dev); break;
        case 'X': fd_connect_failed(&s_dev); break;
        case 'D': fd_disconnected(&s_dev); break;
        case 'P': fd_pong(&s_dev); break;
        case 'W': fd_wake(&s_dev); break;
        case 'R': flush_sound(); fd_reboot(&s_dev); break;
        case 'B':
            if (sscanf(arg, "%d %d", &a, &b) == 2 && a >= 0 && a < SP_BTN_COUNT) fd_press(&s_dev, a, b != 0);
            break;
        case 'M': {
            const size_t n = unhex(arg);
            int16_t *pcm = malloc(n + 2);
            if (!pcm) return 1;
            memcpy(pcm, arg, n);
            fd_mic(&s_dev, pcm, n / 2);
            free(pcm);
            break;
        }
        case 'F': {
            int op = 0, fin = 0, at = 0;
            size_t total = 0, offset = 0;
            if (sscanf(arg, "%d %d %zu %zu %n", &op, &fin, &total, &offset, &at) < 4) return 2;
            const size_t n = unhex(arg + at);
            fd_frame(&s_dev, (uint8_t)op, fin != 0, total, offset, (const uint8_t *)arg + at, n);
            break;
        }
        case 'Q':
            printf("%d %d %d\n", s_dev.mic_sent, s_dev.mic_lost, s_dev.ev_lost);
            fd_free(&s_dev);
            return 0;
        default: return 2;
        }
        flush_sound();
        puts(".");
        fflush(stdout);
    }
    return 0;
}
