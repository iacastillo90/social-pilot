#include "reminders.h"

#include <stdlib.h>
#include <string.h>

#include "proto.h"

void sp_rem_init(sp_reminders_t *r)
{
    memset(r, 0, sizeof *r);
    r->version = SP_REM_VERSION;
}

bool sp_rem_valid(const sp_reminders_t *r)
{
    if (!r || r->version != SP_REM_VERSION) return false;
    if (r->count < 0 || r->count > SP_REM_MAX || r->fired_count < 0 || r->fired_count > SP_REM_MAX) return false;
    for (int i = 0; i < r->count; i++) {
        if (!memchr(r->items[i].id, '\0', SP_REM_ID_LEN) || !memchr(r->items[i].text, '\0', SP_REM_TEXT_LEN)) return false;
    }
    for (int i = 0; i < r->fired_count; i++) {
        if (!memchr(r->fired[i], '\0', SP_REM_ID_LEN)) return false;
    }
    return true;
}

bool sp_rem_make(sp_reminder_t *out, const char *id, int64_t at, const char *text)
{
    if (!out || !id || !id[0] || strlen(id) >= SP_REM_ID_LEN || at <= 0) return false;
    memset(out, 0, sizeof *out);
    memcpy(out->id, id, strlen(id) + 1);
    out->at = at;
    sp_utf8_copy(out->text, sizeof out->text, text ? text : "");
    return true;
}

static bool was_fired(const sp_reminders_t *r, const char *id)
{
    for (int i = 0; i < r->fired_count; i++) {
        if (strcmp(r->fired[i], id) == 0) return true;
    }
    return false;
}

static int by_time(const void *a, const void *b)
{
    const sp_reminder_t *x = a, *y = b;
    if (x->at != y->at) return x->at < y->at ? -1 : 1;
    return strcmp(x->id, y->id);
}

static bool listed(const sp_reminders_t *r, const char *id)
{
    for (int i = 0; i < r->count; i++) {
        if (strcmp(r->items[i].id, id) == 0) return true;
    }
    return false;
}

int sp_rem_replace(sp_reminders_t *r, const sp_reminder_t *items, int n, int64_t now)
{
    int due = 0;
    for (int i = 0; sp_clock_valid(now) && i < r->count; i++) {
        if (r->items[i].at <= now) r->items[due++] = r->items[i];
    }
    r->count = due;
    for (int i = 0; items && i < n && r->count < SP_REM_MAX; i++) {
        const sp_reminder_t *it = &items[i];
        if (!it->id[0] || !memchr(it->id, '\0', SP_REM_ID_LEN) || it->at <= 0 || was_fired(r, it->id) || listed(r, it->id)) continue;
        r->items[r->count++] = *it;
        r->items[r->count - 1].text[SP_REM_TEXT_LEN - 1] = '\0';
    }
    qsort(r->items, (size_t)r->count, sizeof r->items[0], by_time);
    return r->count;
}

static void note_fired(sp_reminders_t *r, const char *id)
{
    if (was_fired(r, id)) return;
    if (r->fired_count == SP_REM_MAX) {
        /* Lleno: se pierde el más viejo (el servidor ya lo dio por visto). */
        memmove(r->fired[0], r->fired[1], sizeof r->fired[0] * (SP_REM_MAX - 1));
        r->fired_count--;
    }
    memcpy(r->fired[r->fired_count++], id, strlen(id) + 1);
}

int sp_rem_take_due(sp_reminders_t *r, int64_t now, bool offline, int64_t max_late_s, sp_reminder_t *out, int max)
{
    if (!sp_clock_valid(now)) return 0;
    int taken = 0, keep = 0;
    for (int i = 0; i < r->count; i++) {
        sp_reminder_t *it = &r->items[i];
        if (it->at > now) {
            r->items[keep++] = *it;
            continue;
        }
        if (!offline && now - it->at <= SP_REM_CONFIRM_S) {
            r->items[keep++] = *it;
            continue;
        }
        if (offline && now - it->at <= max_late_s) {
            note_fired(r, it->id);
            if (out && taken < max) out[taken++] = *it;
        }
    }
    r->count = keep;
    return taken;
}

void sp_rem_told(sp_reminders_t *r, const char *reminder, int64_t now)
{
    const size_t len = strlen(reminder);
    if (!len || !sp_clock_valid(now)) return;
    int keep = 0;
    for (int i = 0; i < r->count; i++) {
        const sp_reminder_t *it = &r->items[i];
        const bool same = strncmp(it->id, reminder, len) == 0 && (it->id[len] == '@' || !it->id[len]);
        if (!same || it->at > now + 5) r->items[keep++] = *it;
    }
    r->count = keep;
}

int sp_rem_fired(const sp_reminders_t *r, const char **ids, int max)
{
    int n = 0;
    for (int i = 0; i < r->fired_count && n < max; i++) ids[n++] = r->fired[i];
    return n;
}

void sp_rem_clear_fired(sp_reminders_t *r)
{
    r->fired_count = 0;
    memset(r->fired, 0, sizeof r->fired);
}

int64_t sp_rem_next_at(const sp_reminders_t *r)
{
    return r->count > 0 ? r->items[0].at : 0;
}

bool sp_clock_valid(int64_t now)
{
    return now > 1704067200; /* 2024-01-01 */
}
