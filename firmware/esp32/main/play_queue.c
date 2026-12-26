#include "play_queue.h"

#include <string.h>

void sp_pq_init(sp_pq_t *q, uint8_t *buf, size_t cap)
{
    memset(q, 0, sizeof *q);
    q->buf = buf;
    q->cap = cap & ~(size_t)1;
    q->gen = 1; /* la 0 queda para los escritores cerrados */
}

void sp_pq_begin(const sp_pq_t *q, sp_pq_writer_t *w, int rate)
{
    w->gen = q->gen;
    w->rate = rate;
    w->odd = -1;
    w->dropped = 0;
}

static void put(sp_pq_t *q, const uint8_t *data, size_t len)
{
    const size_t at = (q->read + q->len) % q->cap;
    const size_t first = len < q->cap - at ? len : q->cap - at;
    memcpy(q->buf + at, data, first);
    memcpy(q->buf, data + first, len - first);
    q->len += len;
}

/* Lugar en el último tramo si es de esa frecuencia; si no, en uno nuevo. NULL si no quedan. */
static sp_pq_segment_t *segment_for(sp_pq_t *q, int rate)
{
    if (q->seg_count > 0) {
        sp_pq_segment_t *last = &q->seg[(q->seg_first + q->seg_count - 1) % SP_PQ_SEGMENTS];
        if (last->rate == rate) return last;
    }
    if (q->seg_count == SP_PQ_SEGMENTS) return NULL;
    sp_pq_segment_t *seg = &q->seg[(q->seg_first + q->seg_count++) % SP_PQ_SEGMENTS];
    seg->rate = rate;
    seg->bytes = 0;
    return seg;
}

bool sp_pq_write(sp_pq_t *q, sp_pq_writer_t *w, const uint8_t *data, size_t len)
{
    if (w->gen != q->gen || !len) return true;
    if (w->dropped) {
        w->dropped += len;
        return false;
    }
    const size_t total = len + (w->odd >= 0 ? 1 : 0);
    const size_t whole = total & ~(size_t)1;
    if (!whole) {
        w->odd = data[0];
        return true;
    }
    sp_pq_segment_t *seg = q->len < q->cap ? segment_for(q, w->rate) : NULL;
    const size_t room = seg ? q->cap - q->len : 0;
    const size_t take = whole < room ? whole : room;
    if (take < whole) w->dropped = total - take;
    if (take > 0) {
        size_t rest = take;
        if (w->odd >= 0) {
            const uint8_t pair[2] = {(uint8_t)w->odd, *data++};
            put(q, pair, 2);
            rest -= 2;
        }
        put(q, data, rest);
        data += rest;
        seg->bytes += take;
    }
    w->odd = !w->dropped && (total & 1) ? data[0] : -1;
    return !w->dropped;
}

void sp_pq_stop(sp_pq_t *q)
{
    q->read = q->len = 0;
    q->seg_first = q->seg_count = 0;
    q->sounding = false;
    if (++q->gen == 0) q->gen = 1;
}

size_t sp_pq_read(sp_pq_t *q, uint8_t *out, size_t cap, sp_pq_chunk_t *chunk)
{
    chunk->gen = q->gen;
    chunk->rate = 0;
    if (!q->len) return 0;
    sp_pq_segment_t *seg = &q->seg[q->seg_first];
    cap &= ~(size_t)1;
    const size_t n = seg->bytes < cap ? seg->bytes : cap;
    const size_t first = n < q->cap - q->read ? n : q->cap - q->read;
    memcpy(out, q->buf + q->read, first);
    memcpy(out + first, q->buf, n - first);
    q->read = (q->read + n) % q->cap;
    q->len -= n;
    chunk->rate = seg->rate;
    seg->bytes -= n;
    if (!seg->bytes) {
        q->seg_first = (q->seg_first + 1) % SP_PQ_SEGMENTS;
        q->seg_count--;
    }
    q->sounding = true;
    return n;
}

void sp_pq_idle(sp_pq_t *q)
{
    q->sounding = false;
}

bool sp_pq_playing(const sp_pq_t *q)
{
    return q->sounding || q->len > 0;
}
