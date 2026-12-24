/* Cola del parlante (main/play_queue.c): orden, cortes y que nadie espere cuando está llena. */
#define _GNU_SOURCE
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#include "../../main/play_queue.h"

static int failures;
#define CHECK(cond)                                                    \
    do {                                                               \
        if (!(cond)) {                                                 \
            fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #cond); \
            failures++;                                                \
        }                                                              \
    } while (0)

static void test_order_and_wrap(void)
{
    uint8_t mem[10], out[10];
    sp_pq_t q;
    sp_pq_writer_t w = {0};
    sp_pq_chunk_t c;
    sp_pq_init(&q, mem, sizeof mem);
    /* Sin `begin`, lo que se escriba se ignora. */
    CHECK(sp_pq_write(&q, &w, (const uint8_t *)"ab", 2) && !sp_pq_playing(&q));
    sp_pq_begin(&q, &w, 22050);
    uint8_t next_in = 0, next_out = 0;
    for (int i = 0; i < 50; i++) {
        uint8_t in[6];
        for (size_t k = 0; k < sizeof in; k++) in[k] = next_in++;
        CHECK(sp_pq_write(&q, &w, in, sizeof in));
        CHECK(sp_pq_read(&q, out, 4, &c) == 4 && c.rate == 22050);
        for (int k = 0; k < 4; k++) CHECK(out[k] == next_out++);
        CHECK(sp_pq_read(&q, out, sizeof out, &c) == 2);
        for (int k = 0; k < 2; k++) CHECK(out[k] == next_out++);
    }
    CHECK(sp_pq_playing(&q)); /* el parlante todavía tiene lo último */
    sp_pq_idle(&q);
    CHECK(!sp_pq_playing(&q));
}

static void test_odd_bytes(void)
{
    uint8_t mem[32], out[32];
    sp_pq_t q;
    sp_pq_writer_t w = {0};
    sp_pq_chunk_t c;
    sp_pq_init(&q, mem, sizeof mem);
    sp_pq_begin(&q, &w, 16000);
    sp_pq_write(&q, &w, (const uint8_t *)"a", 1);
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 0);
    sp_pq_write(&q, &w, (const uint8_t *)"bcd", 3);
    sp_pq_write(&q, &w, (const uint8_t *)"efg", 3);
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 6 && !memcmp(out, "abcdef", 6));
    /* El byte suelto de una respuesta no corre las muestras de la siguiente. */
    sp_pq_begin(&q, &w, 16000);
    sp_pq_write(&q, &w, (const uint8_t *)"12", 2);
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 2 && !memcmp(out, "12", 2));
}

static void test_rates(void)
{
    uint8_t mem[64], out[64];
    sp_pq_t q;
    sp_pq_writer_t voice = {0}, chime = {0};
    sp_pq_chunk_t c;
    sp_pq_init(&q, mem, sizeof mem);
    sp_pq_begin(&q, &voice, 22050);
    sp_pq_write(&q, &voice, (const uint8_t *)"aaaa", 4);
    sp_pq_begin(&q, &chime, 16000);
    sp_pq_write(&q, &chime, (const uint8_t *)"bb", 2);
    sp_pq_write(&q, &voice, (const uint8_t *)"cc", 2);
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 4 && c.rate == 22050 && out[0] == 'a');
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 2 && c.rate == 16000 && out[0] == 'b');
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 2 && c.rate == 22050 && out[0] == 'c');
    /* Más cambios de frecuencia que tramos: se descarta, sin romper lo que ya estaba. */
    int stored = 0;
    for (int i = 0; i < SP_PQ_SEGMENTS + 4; i++) {
        sp_pq_begin(&q, &voice, 8000 + i);
        if (sp_pq_write(&q, &voice, (const uint8_t *)"zz", 2)) stored++;
    }
    CHECK(stored == SP_PQ_SEGMENTS);
    for (int i = 0; i < stored; i++) CHECK(sp_pq_read(&q, out, sizeof out, &c) == 2 && c.rate == 8000 + i);
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 0);
}

static void test_stop_then_start(void)
{
    uint8_t mem[64], out[64];
    sp_pq_t q;
    sp_pq_writer_t w = {0}, chime = {0};
    sp_pq_chunk_t before, c;
    sp_pq_init(&q, mem, sizeof mem);
    sp_pq_begin(&q, &w, 22050);
    sp_pq_write(&q, &w, (const uint8_t *)"viejo!", 6);
    CHECK(sp_pq_read(&q, out, 2, &before) == 2);
    /* audio_stop y audio_start seguidos, antes de que el parlante se entere; tres veces. */
    for (int i = 0; i < 3; i++) {
        sp_pq_stop(&q);
        CHECK(!sp_pq_playing(&q));
        /* Lo que venía en camino del turno viejo no entra. */
        CHECK(sp_pq_write(&q, &w, (const uint8_t *)"tarde.", 6) && !sp_pq_playing(&q));
        sp_pq_begin(&q, &w, 16000);
        sp_pq_write(&q, &w, (const uint8_t *)"nuevo", 5);
        sp_pq_write(&q, &w, (const uint8_t *)&i, 1);
        CHECK(sp_pq_playing(&q));
    }
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 6 && !memcmp(out, "nuevo", 5) && out[5] == 2 && c.rate == 16000);
    CHECK(c.gen != before.gen); /* así el parlante sabe que tiene que vaciar el I2S */
    /* La campana no reabre la voz cortada. */
    sp_pq_stop(&q);
    sp_pq_begin(&q, &chime, 16000);
    sp_pq_write(&q, &chime, (const uint8_t *)"din", 3);
    sp_pq_write(&q, &w, (const uint8_t *)"xx", 2);
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 2 && out[0] == 'd');
    /* La generación 0 es la de los escritores cerrados: al dar la vuelta se saltea. */
    q.gen = UINT32_MAX;
    sp_pq_stop(&q);
    CHECK(q.gen == 1);
}

static void test_full(void)
{
    uint8_t mem[8], out[8];
    sp_pq_t q;
    sp_pq_writer_t w = {0};
    sp_pq_chunk_t c;
    sp_pq_init(&q, mem, sizeof mem);
    sp_pq_begin(&q, &w, 22050);
    CHECK(!sp_pq_write(&q, &w, (const uint8_t *)"0123456789", 10));
    CHECK(w.dropped == 2);
    CHECK(sp_pq_read(&q, out, 4, &c) == 4);
    /* Aunque haya lugar, el resto de esa respuesta se descarta: no suena salteada. */
    CHECK(!sp_pq_write(&q, &w, (const uint8_t *)"abc", 3) && w.dropped == 5);
    CHECK(sp_pq_read(&q, out, sizeof out, &c) == 4 && !memcmp(out, "4567", 4));
    sp_pq_begin(&q, &w, 22050);
    CHECK(sp_pq_write(&q, &w, (const uint8_t *)"ok", 2) && w.dropped == 0);
}

/*
 * El peor caso del equipo: el cliente WebSocket llama al callback con su mutex tomado y
 * el micrófono usa ese mismo mutex para mandar, con 200 ms de paciencia. El parlante está
 * trabado y la cola llena; después del audio llega `audio_stop`.
 */
typedef struct {
    pthread_mutex_t client; /* el de esp_websocket_client */
    pthread_mutex_t lock;   /* el de la cola */
    sp_pq_t q;
    sp_pq_writer_t w;
    bool old_wait;
    atomic_bool done;
    int64_t stopped_ms;
    int mic_sent, mic_lost;
} device_t;

static int64_t now_ms(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static void sleep_ms(int ms)
{
    const struct timespec t = {.tv_sec = ms / 1000, .tv_nsec = (long)(ms % 1000) * 1000000};
    nanosleep(&t, NULL);
}

static void on_audio(device_t *d, const uint8_t *data, size_t len)
{
    /* Lo que hacía antes sp_audio_play_write: esperar lugar hasta 2 s. */
    for (int waited = 0; d->old_wait && waited < 2000; waited += 10) {
        pthread_mutex_lock(&d->lock);
        const bool room = d->q.cap - d->q.len >= len;
        pthread_mutex_unlock(&d->lock);
        if (room) break;
        sleep_ms(10);
    }
    pthread_mutex_lock(&d->lock);
    sp_pq_write(&d->q, &d->w, data, len);
    pthread_mutex_unlock(&d->lock);
}

static void *mic_task(void *arg)
{
    device_t *d = arg;
    while (!d->done) {
        struct timespec until;
        clock_gettime(CLOCK_REALTIME, &until);
        until.tv_nsec += 200 * 1000000;
        until.tv_sec += until.tv_nsec / 1000000000;
        until.tv_nsec %= 1000000000;
        if (pthread_mutex_timedlock(&d->client, &until) == 0) {
            d->mic_sent++;
            pthread_mutex_unlock(&d->client);
        } else {
            d->mic_lost++;
        }
        sleep_ms(5);
    }
    return NULL;
}

static void run_stuck_speaker(device_t *d, bool old_wait)
{
    static uint8_t mem[4096];
    const uint8_t packet[1024] = {0};
    memset(d, 0, sizeof *d);
    pthread_mutex_init(&d->client, NULL);
    pthread_mutex_init(&d->lock, NULL);
    d->old_wait = old_wait;
    sp_pq_init(&d->q, mem, sizeof mem);
    sp_pq_begin(&d->q, &d->w, 22050);
    pthread_t mic;
    pthread_create(&mic, NULL, mic_task, d);
    const int64_t start = now_ms();
    for (int i = 0; i < 5; i++) { /* el quinto ya no entra */
        pthread_mutex_lock(&d->client);
        on_audio(d, packet, sizeof packet);
        pthread_mutex_unlock(&d->client);
        sleep_ms(20);
    }
    pthread_mutex_lock(&d->client);
    pthread_mutex_lock(&d->lock);
    sp_pq_stop(&d->q);
    pthread_mutex_unlock(&d->lock);
    d->stopped_ms = now_ms() - start;
    pthread_mutex_unlock(&d->client);
    d->done = true;
    pthread_join(mic, NULL);
    pthread_mutex_destroy(&d->client);
    pthread_mutex_destroy(&d->lock);
}

static void test_mic_keeps_going(void)
{
    static device_t d;
    run_stuck_speaker(&d, false);
    printf("parlante trabado, ahora:  %d bloques de micrófono, %d perdidos, audio_stop a los %lld ms\n", d.mic_sent, d.mic_lost,
           (long long)d.stopped_ms);
    CHECK(d.mic_lost == 0 && d.mic_sent > 5);
    CHECK(d.stopped_ms < 1000);
    CHECK(!sp_pq_playing(&d.q));
    /* El mismo escenario con la espera anterior reproduce el problema: la prueba sirve para detectarlo. */
    run_stuck_speaker(&d, true);
    printf("parlante trabado, antes:  %d bloques de micrófono, %d perdidos, audio_stop a los %lld ms\n", d.mic_sent, d.mic_lost,
           (long long)d.stopped_ms);
    CHECK(d.mic_lost > 0);
    CHECK(d.stopped_ms >= 2000);
}

int main(void)
{
    test_order_and_wrap();
    test_odd_bytes();
    test_rates();
    test_stop_then_start();
    test_full();
    test_mic_keeps_going();
    if (failures) {
        fprintf(stderr, "%d comprobaciones fallaron\n", failures);
        return 1;
    }
    puts("firmware: pruebas de play_queue.c OK");
    return 0;
}
