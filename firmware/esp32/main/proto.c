#include "proto.h"

#include <ctype.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int sp_json_escape(const char *in, char *out, size_t cap)
{
    size_t n = 0;
    for (const unsigned char *p = (const unsigned char *)(in ? in : ""); *p; p++) {
        char buf[8];
        const char *piece = NULL;
        size_t len = 1;
        switch (*p) {
        case '"': piece = "\\\""; len = 2; break;
        case '\\': piece = "\\\\"; len = 2; break;
        case '\n': piece = "\\n"; len = 2; break;
        case '\r': piece = "\\r"; len = 2; break;
        case '\t': piece = "\\t"; len = 2; break;
        default:
            if (*p < 0x20) {
                snprintf(buf, sizeof buf, "\\u%04x", *p);
                piece = buf;
                len = 6;
            }
        }
        if (n + len + 1 > cap) return -1;
        if (piece) memcpy(out + n, piece, len);
        else out[n] = (char)*p;
        n += len;
    }
    if (n + 1 > cap) return -1;
    out[n] = '\0';
    return (int)n;
}

static int finish(int written, size_t cap)
{
    return (written < 0 || (size_t)written >= cap) ? -1 : written;
}

int sp_build_auth(char *out, size_t cap, const char *token, const char *device_id, const char *firmware)
{
    return sp_build_auth_ex(out, cap, token, device_id, firmware, NULL, 0, NULL, 0);
}

/* Agrega `,"key":["a","b"]` en out+*n. Devuelve false si no entra. */
static bool append_list(char *out, size_t cap, size_t *n, const char *key, const char *const *items, size_t count)
{
    if (count == 0) return true;
    int w = snprintf(out + *n, cap - *n, ",\"%s\":[", key);
    if (w < 0 || (size_t)w >= cap - *n) return false;
    *n += (size_t)w;
    for (size_t i = 0; i < count; i++) {
        if (*n + 2 >= cap) return false;
        if (i > 0) out[(*n)++] = ',';
        out[(*n)++] = '"';
        const int e = sp_json_escape(items[i], out + *n, cap - *n);
        if (e < 0) return false;
        *n += (size_t)e;
        if (*n + 2 >= cap) return false;
        out[(*n)++] = '"';
    }
    if (*n + 2 > cap) return false;
    out[(*n)++] = ']';
    out[*n] = '\0';
    return true;
}

int sp_build_auth_ex(char *out, size_t cap, const char *token, const char *device_id, const char *firmware,
                     const char *const *caps, size_t ncaps, const char *const *fired, size_t nfired)
{
    char t[256], d[96], f[64];
    if (!out || cap == 0) return -1;
    if (sp_json_escape(token, t, sizeof t) < 0 || sp_json_escape(device_id, d, sizeof d) < 0 || sp_json_escape(firmware, f, sizeof f) < 0) {
        return -1;
    }
    const int w = snprintf(out, cap, "{\"type\":\"auth\",\"token\":\"%s\",\"deviceId\":\"%s\",\"firmware\":\"%s\",\"protocol\":%d", t, d, f,
                           SP_PROTOCOL_VERSION);
    if (w < 0 || (size_t)w >= cap) return -1;
    size_t n = (size_t)w;
    if (!append_list(out, cap, &n, "capabilities", caps, caps ? ncaps : 0)) return -1;
    if (!append_list(out, cap, &n, "fired", fired, fired ? nfired : 0)) return -1;
    if (n + 2 > cap) return -1;
    out[n++] = '}';
    out[n] = '\0';
    return (int)n;
}

int sp_build_audio_start(char *out, size_t cap, int sample_rate, bool vad)
{
    return finish(snprintf(out, cap, "{\"type\":\"audio_start\",\"sampleRate\":%d,\"format\":\"pcm16\",\"vad\":%s}", sample_rate, vad ? "true" : "false"), cap);
}

int sp_build_simple(char *out, size_t cap, const char *type)
{
    char t[48];
    if (sp_json_escape(type, t, sizeof t) < 0) return -1;
    return finish(snprintf(out, cap, "{\"type\":\"%s\"}", t), cap);
}

int sp_build_confirm(char *out, size_t cap, bool approve)
{
    return finish(snprintf(out, cap, "{\"type\":\"confirm\",\"decision\":\"%s\"}", approve ? "approve" : "reject"), cap);
}

int sp_build_decide_pending(char *out, size_t cap, const char *id, bool approve, const char *payload_hash)
{
    char i[128], h[160];
    if (!id || !id[0] || !payload_hash || !payload_hash[0]) return -1;
    if (sp_json_escape(id, i, sizeof i) < 0 || sp_json_escape(payload_hash, h, sizeof h) < 0) return -1;
    return finish(snprintf(out, cap, "{\"type\":\"decide_pending\",\"id\":\"%s\",\"decision\":\"%s\",\"payloadHash\":\"%s\"}", i,
                           approve ? "approve" : "reject", h),
                  cap);
}

sp_state_t sp_parse_state(const char *name)
{
    if (!name) return SP_STATE_UNKNOWN;
    if (strcmp(name, "idle") == 0) return SP_STATE_IDLE;
    if (strcmp(name, "listening") == 0) return SP_STATE_LISTENING;
    if (strcmp(name, "thinking") == 0) return SP_STATE_THINKING;
    if (strcmp(name, "speaking") == 0) return SP_STATE_SPEAKING;
    return SP_STATE_UNKNOWN;
}

sp_device_cmd_t sp_parse_device_cmd(const char *name)
{
    if (!name) return SP_CMD_UNKNOWN;
    if (strcmp(name, "set_volume") == 0) return SP_CMD_SET_VOLUME;
    if (strcmp(name, "set_brightness") == 0) return SP_CMD_SET_BRIGHTNESS;
    if (strcmp(name, "status") == 0) return SP_CMD_STATUS;
    return SP_CMD_UNKNOWN;
}

int sp_clamp_level(double value)
{
    if (!(value == value)) return 0; /* NaN */
    if (value <= 0) return 0;
    if (value >= 100) return 100;
    return (int)(value + 0.5);
}

int sp_build_device_ok(char *out, size_t cap, const char *id, const char *result_json)
{
    char i[96];
    if (!id || !id[0] || sp_json_escape(id, i, sizeof i) < 0) return -1;
    return finish(snprintf(out, cap, "{\"type\":\"device_result\",\"id\":\"%s\",\"ok\":true,\"result\":%s}", i,
                           result_json && result_json[0] ? result_json : "{}"),
                  cap);
}

int sp_build_device_error(char *out, size_t cap, const char *id, const char *error)
{
    char i[96], e[200];
    if (!id || !id[0] || sp_json_escape(id, i, sizeof i) < 0) return -1;
    if (sp_json_escape(error ? error : "error", e, sizeof e) < 0) return -1;
    return finish(snprintf(out, cap, "{\"type\":\"device_result\",\"id\":\"%s\",\"ok\":false,\"error\":\"%s\"}", i, e), cap);
}

int sp_build_status_json(char *out, size_t cap, const sp_device_status_t *s)
{
    char f[64];
    if (!s || sp_json_escape(s->firmware ? s->firmware : "", f, sizeof f) < 0) return -1;
    return finish(snprintf(out, cap,
                           "{\"volume\":%d,\"brightness\":%d,\"display\":%s,\"firmware\":\"%s\",\"rssi\":%d,\"uptimeS\":%ld,"
                           "\"offlineReminders\":%d}",
                           s->volume, s->brightness, s->display ? "true" : "false", f, s->rssi, s->uptime_s, s->reminders),
                  cap);
}

int32_t sp_volume_gain_q15(int volume)
{
    if (volume <= 0) return 0;
    if (volume >= 100) return 32768;
    return (int32_t)((32768LL * volume * volume + 5000) / 10000);
}

void sp_pcm16_apply_gain(int16_t *pcm, size_t samples, int32_t gain_q15)
{
    if (!pcm || gain_q15 >= 32768) return;
    if (gain_q15 < 0) gain_q15 = 0;
    for (size_t i = 0; i < samples; i++) {
        const int32_t v = (int32_t)pcm[i] * gain_q15;
        pcm[i] = (int16_t)((v + (v >= 0 ? 16384 : -16384)) / 32768);
    }
}

size_t sp_chime_render(int16_t *out, size_t cap, int rate)
{
    if (!out || rate < 8000 || rate > 48000) return 0;
    /* Dos notas (Mi5 y Do5) que se apagan solas, 0,45 s cada una. */
    static const double notes[2] = {659.25, 523.25};
    const size_t per_note = (size_t)rate * 45 / 100;
    size_t n = 0;
    for (int k = 0; k < 2; k++) {
        double phase = 0.0;
        const double step = 2.0 * 3.14159265358979323846 * notes[k] / (double)rate;
        for (size_t i = 0; i < per_note && n < cap; i++, n++) {
            const double t = (double)i / (double)per_note;
            const double attack = i < (size_t)rate / 200 ? (double)i / ((double)rate / 200.0) : 1.0;
            const double env = attack * (1.0 - t) * (1.0 - t);
            out[n] = (int16_t)(sin(phase) * env * 12000.0);
            phase += step;
        }
    }
    return n;
}

size_t sp_utf8_copy(char *out, size_t cap, const char *in)
{
    if (!out || cap == 0) return 0;
    size_t n = in ? strlen(in) : 0;
    if (n > cap - 1) {
        n = cap - 1;
        /* Retrocede hasta el inicio del carácter que quedó cortado. */
        while (n > 0 && ((unsigned char)in[n] & 0xC0) == 0x80) n--;
    }
    if (n) memcpy(out, in, n);
    out[n] = '\0';
    return n;
}

void sp_pcm32_to_pcm16(const int32_t *in, int16_t *out, size_t samples, int shift)
{
    for (size_t i = 0; i < samples; i++) {
        int32_t v = in[i] >> shift;
        if (v > INT16_MAX) v = INT16_MAX;
        if (v < INT16_MIN) v = INT16_MIN;
        out[i] = (int16_t)v;
    }
}

size_t sp_resample_linear(const int16_t *in, size_t in_len, int in_rate, int16_t *out, size_t out_cap, int out_rate, double *pos)
{
    if (!in || !out || in_len == 0 || in_rate <= 0 || out_rate <= 0) return 0;
    const double step = (double)in_rate / (double)out_rate;
    double p = pos ? *pos : 0.0;
    size_t n = 0;
    while (n < out_cap && p < (double)(in_len - 1)) {
        size_t i = (size_t)p;
        double frac = p - (double)i;
        double v = (double)in[i] + ((double)in[i + 1] - (double)in[i]) * frac;
        out[n++] = (int16_t)(v >= 0 ? v + 0.5 : v - 0.5);
        p += step;
    }
    if (pos) *pos = p - (double)(in_len - 1);
    return n;
}

void sp_interleave_mr(const int16_t *mic, const int16_t *ref, int16_t *out, size_t samples)
{
    for (size_t i = 0; i < samples; i++) {
        out[2 * i] = mic[i];
        out[2 * i + 1] = ref ? ref[i] : 0;
    }
}

bool sp_valid_ws_url(const char *url)
{
    if (!url) return false;
    const char *rest = NULL;
    if (strncmp(url, "ws://", 5) == 0) rest = url + 5;
    else if (strncmp(url, "wss://", 6) == 0) rest = url + 6;
    else return false;
    if (!*rest || *rest == '/' || *rest == ':') return false;
    for (const char *p = url; *p; p++) {
        if ((unsigned char)*p <= 0x20 || (unsigned char)*p >= 0x7f) return false;
    }
    return strlen(url) < 200;
}

bool sp_valid_token(const char *token)
{
    if (!token) return false;
    size_t n = strlen(token);
    if (n < 8 || n > 200) return false;
    for (const char *p = token; *p; p++) {
        if ((unsigned char)*p <= 0x20 || (unsigned char)*p >= 0x7f || *p == '"' || *p == '\\') return false;
    }
    return true;
}

static void parse_version(const char *s, long part[3])
{
    part[0] = part[1] = part[2] = 0;
    if (!s) return;
    if (*s == 'v' || *s == 'V') s++;
    for (int i = 0; i < 3 && *s && *s != '-' && *s != '+'; i++) {
        char *end = NULL;
        part[i] = strtol(s, &end, 10);
        if (end == s) break;
        s = end;
        if (*s == '.') s++;
        else break;
    }
}

int sp_version_compare(const char *a, const char *b)
{
    long x[3], y[3];
    parse_version(a, x);
    parse_version(b, y);
    for (int i = 0; i < 3; i++) {
        if (x[i] != y[i]) return x[i] < y[i] ? -1 : 1;
    }
    return 0;
}

static int hexval(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    c = (char)tolower((unsigned char)c);
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
}

void sp_url_decode(char *s)
{
    char *w = s;
    for (char *r = s; *r; r++) {
        if (*r == '+') {
            *w++ = ' ';
        } else if (*r == '%' && hexval(r[1]) >= 0 && hexval(r[2]) >= 0) {
            *w++ = (char)(hexval(r[1]) * 16 + hexval(r[2]));
            r += 2;
        } else {
            *w++ = *r;
        }
    }
    *w = '\0';
}

bool sp_form_value(const char *body, const char *key, char *out, size_t cap)
{
    if (!body || !key || !out || cap == 0) return false;
    size_t klen = strlen(key);
    const char *p = body;
    while (*p) {
        const char *end = strchr(p, '&');
        size_t len = end ? (size_t)(end - p) : strlen(p);
        if (len > klen && strncmp(p, key, klen) == 0 && p[klen] == '=') {
            size_t vlen = len - klen - 1;
            if (vlen + 1 > cap) return false;
            memcpy(out, p + klen + 1, vlen);
            out[vlen] = '\0';
            sp_url_decode(out);
            return true;
        }
        if (!end) break;
        p = end + 1;
    }
    return false;
}
