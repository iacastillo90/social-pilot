#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/*
 * Cola de audio PCM16 mono entre quien lo recibe (red, campana) y la tarea del
 * parlante. Lógica pura: no espera, no reserva memoria y no se protege sola;
 * quien la usa pone un mutex alrededor de cada llamada (ver audio.c).
 *
 * - Cada tramo guarda su frecuencia, así un cambio no afecta al audio anterior.
 * - `sp_pq_stop` vacía la cola en el acto y cambia la generación: lo que se
 *   encole después es siempre audio nuevo, y quien venía escribiendo queda
 *   cerrado hasta su próximo `sp_pq_begin`.
 * - Si no entra más, se descarta el resto de esa respuesta (se oye el principio
 *   entero en vez de pedazos salteados) y se cuenta en `dropped`.
 */
#define SP_PQ_SEGMENTS 16

typedef struct {
    int rate;
    size_t bytes;
} sp_pq_segment_t;

typedef struct {
    uint8_t *buf;
    size_t cap;  /* siempre par */
    size_t read; /* posición del próximo byte a leer */
    size_t len;  /* bytes en cola */
    sp_pq_segment_t seg[SP_PQ_SEGMENTS];
    int seg_first;
    int seg_count;
    uint32_t gen;
    bool sounding; /* el parlante tiene audio de esta generación */
} sp_pq_t;

/* Uno por origen de audio. En cero está cerrado: lo que escriba se ignora. */
typedef struct {
    uint32_t gen;
    int rate;
    int odd;        /* byte suelto entre dos paquetes, o -1 */
    size_t dropped; /* bytes que no entraron desde el último `begin` */
} sp_pq_writer_t;

typedef struct {
    int rate;
    uint32_t gen;
} sp_pq_chunk_t;

void sp_pq_init(sp_pq_t *q, uint8_t *buf, size_t cap);
void sp_pq_begin(const sp_pq_t *q, sp_pq_writer_t *w, int rate);
/* Encola lo que entre y vuelve enseguida. false si descartó algo por falta de lugar. */
bool sp_pq_write(sp_pq_t *q, sp_pq_writer_t *w, const uint8_t *data, size_t len);
/* Descarta todo lo que hay en cola. */
void sp_pq_stop(sp_pq_t *q);
/* Saca muestras enteras de un solo tramo. Devuelve los bytes; `chunk->gen` vale aunque sean 0. */
size_t sp_pq_read(sp_pq_t *q, uint8_t *out, size_t cap, sp_pq_chunk_t *chunk);
/* El parlante terminó lo que tenía y no llegó nada más. */
void sp_pq_idle(sp_pq_t *q);
bool sp_pq_playing(const sp_pq_t *q);
