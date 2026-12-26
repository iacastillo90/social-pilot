/* Pruebas en la PC de la lógica pura del firmware: make -C firmware/esp32/test/host */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../../main/face.h"
#include "../../main/proto.h"
#include "../../main/reminders.h"

static int failures = 0;
#define CHECK(cond)                                                       \
    do {                                                                  \
        if (!(cond)) {                                                    \
            fprintf(stderr, "%s:%d: falló %s\n", __FILE__, __LINE__, #cond); \
            failures++;                                                   \
        }                                                                 \
    } while (0)

static void test_messages(void)
{
    char buf[512];
    CHECK(sp_build_auth(buf, sizeof buf, "spd_abc\"x", "sp-a1b2c3", "0.1.0") > 0);
    CHECK(strcmp(buf, "{\"type\":\"auth\",\"token\":\"spd_abc\\\"x\",\"deviceId\":\"sp-a1b2c3\",\"firmware\":\"0.1.0\",\"protocol\":1}") == 0);
    CHECK(sp_build_audio_start(buf, sizeof buf, 16000, true) > 0);
    CHECK(strcmp(buf, "{\"type\":\"audio_start\",\"sampleRate\":16000,\"format\":\"pcm16\",\"vad\":true}") == 0);
    CHECK(sp_build_confirm(buf, sizeof buf, false) > 0 && strstr(buf, "\"reject\""));
    CHECK(sp_build_decide_pending(buf, sizeof buf, "act-1", true, "abc") > 0);
    CHECK(strcmp(buf, "{\"type\":\"decide_pending\",\"id\":\"act-1\",\"decision\":\"approve\",\"payloadHash\":\"abc\"}") == 0);
    CHECK(sp_build_decide_pending(buf, sizeof buf, "", true, "abc") == -1);
    CHECK(sp_build_decide_pending(buf, 20, "act-1", false, "abc") == -1);
    CHECK(sp_build_simple(buf, sizeof buf, "audio_end") > 0 && strcmp(buf, "{\"type\":\"audio_end\"}") == 0);
    CHECK(sp_build_simple(buf, 8, "audio_end") == -1);

    char esc[32];
    CHECK(sp_json_escape("a\nb\x01", esc, sizeof esc) == 10);
    CHECK(strcmp(esc, "a\\nb\\u0001") == 0);
    CHECK(sp_json_escape("demasiado largo", esc, 5) == -1);
}

static void test_states(void)
{
    CHECK(sp_parse_state("listening") == SP_STATE_LISTENING);
    CHECK(sp_parse_state("speaking") == SP_STATE_SPEAKING);
    CHECK(sp_parse_state("otro") == SP_STATE_UNKNOWN);
    CHECK(sp_parse_state(NULL) == SP_STATE_UNKNOWN);
}

static void test_audio(void)
{
    int32_t in[4] = {0x7fffffff, (int32_t)0x80000000, 1 << 16, -(1 << 16)};
    int16_t out[4];
    sp_pcm32_to_pcm16(in, out, 4, 14);
    CHECK(out[0] == 32767 && out[1] == -32768 && out[2] == 4 && out[3] == -4);

    /* 22050 -> 16000: una rampa sigue siendo una rampa y la fase se conserva entre bloques. */
    int16_t ramp[441];
    for (int i = 0; i < 441; i++) ramp[i] = (int16_t)(i * 10);
    int16_t res[400];
    double pos = 0;
    size_t n = sp_resample_linear(ramp, 441, 22050, res, 400, 16000, &pos);
    CHECK(n >= 318 && n <= 320);
    for (size_t i = 1; i < n; i++) CHECK(res[i] > res[i - 1]);
    CHECK(pos >= 0 && pos < 22050.0 / 16000.0);

    int16_t mic[3] = {1, 2, 3}, ref[3] = {7, 8, 9}, mr[6];
    sp_interleave_mr(mic, ref, mr, 3);
    CHECK(mr[0] == 1 && mr[1] == 7 && mr[4] == 3 && mr[5] == 9);
    sp_interleave_mr(mic, NULL, mr, 3);
    CHECK(mr[1] == 0 && mr[5] == 0);
}

static void test_validation(void)
{
    CHECK(sp_valid_ws_url("ws://192.168.1.10:8790"));
    CHECK(sp_valid_ws_url("wss://pilot.example.com/voice"));
    CHECK(!sp_valid_ws_url("http://x"));
    CHECK(!sp_valid_ws_url("ws://"));
    CHECK(!sp_valid_ws_url("ws://a b"));
    CHECK(sp_valid_token("spd_0123456789"));
    CHECK(!sp_valid_token("corto"));
    CHECK(!sp_valid_token("con espacio 123"));

    CHECK(sp_version_compare("0.2.0", "0.1.9") > 0);
    CHECK(sp_version_compare("v1.0.0", "1.0.0") == 0);
    CHECK(sp_version_compare("1.0.0-rc1", "1.0.1") < 0);
    CHECK(sp_version_compare("1.10.0", "1.9.0") > 0);
}

static void test_form(void)
{
    const char *body = "ssid=Casa+de+Ivan&pass=a%26b%3Dc&server=ws%3A%2F%2F10.0.0.2%3A8790&token=spd_x";
    char v[64];
    CHECK(sp_form_value(body, "ssid", v, sizeof v) && strcmp(v, "Casa de Ivan") == 0);
    CHECK(sp_form_value(body, "pass", v, sizeof v) && strcmp(v, "a&b=c") == 0);
    CHECK(sp_form_value(body, "server", v, sizeof v) && strcmp(v, "ws://10.0.0.2:8790") == 0);
    CHECK(!sp_form_value(body, "ota", v, sizeof v));
    CHECK(!sp_form_value(body, "server", v, 5));
}

static void test_device(void)
{
    char buf[1024];
    const char *caps[] = {"volume", "offline_reminders"};
    const char *fired[] = {"rem_1@2026-12-17T13:00:00.000Z", "rem_\"2"};
    CHECK(sp_build_auth_ex(buf, sizeof buf, "spd_tok12345", "sp-a1", "0.2.0", caps, 2, fired, 2) > 0);
    CHECK(strcmp(buf, "{\"type\":\"auth\",\"token\":\"spd_tok12345\",\"deviceId\":\"sp-a1\",\"firmware\":\"0.2.0\",\"protocol\":1,"
                      "\"capabilities\":[\"volume\",\"offline_reminders\"],\"fired\":[\"rem_1@2026-12-17T13:00:00.000Z\",\"rem_\\\"2\"]}") == 0);
    /* Sin listas queda igual que el auth de siempre. */
    char plain[256];
    CHECK(sp_build_auth(plain, sizeof plain, "spd_tok12345", "sp-a1", "0.2.0") > 0);
    CHECK(sp_build_auth_ex(buf, sizeof buf, "spd_tok12345", "sp-a1", "0.2.0", NULL, 0, NULL, 0) > 0 && strcmp(buf, plain) == 0);
    /* Si no entra, -1 en cualquier punto (nunca JSON cortado). */
    for (size_t cap = 1; cap < 200; cap++) {
        const int n = sp_build_auth_ex(buf, cap, "spd_tok12345", "sp-a1", "0.2.0", caps, 2, fired, 2);
        CHECK(n == -1 || (size_t)n < cap);
        if (n > 0) CHECK(buf[n - 1] == '}');
    }

    CHECK(sp_parse_device_cmd("set_volume") == SP_CMD_SET_VOLUME);
    CHECK(sp_parse_device_cmd("set_brightness") == SP_CMD_SET_BRIGHTNESS);
    CHECK(sp_parse_device_cmd("status") == SP_CMD_STATUS);
    CHECK(sp_parse_device_cmd("reboot") == SP_CMD_UNKNOWN && sp_parse_device_cmd(NULL) == SP_CMD_UNKNOWN);
    CHECK(sp_clamp_level(-3) == 0 && sp_clamp_level(42.4) == 42 && sp_clamp_level(42.5) == 43 && sp_clamp_level(250) == 100);
    CHECK(sp_clamp_level(0.0 / 0.0) == 0);

    CHECK(sp_build_device_ok(buf, sizeof buf, "c-1", "{\"volume\":30}") > 0);
    CHECK(strcmp(buf, "{\"type\":\"device_result\",\"id\":\"c-1\",\"ok\":true,\"result\":{\"volume\":30}}") == 0);
    CHECK(sp_build_device_error(buf, sizeof buf, "c-1", "sin \"pantalla\"") > 0);
    CHECK(strcmp(buf, "{\"type\":\"device_result\",\"id\":\"c-1\",\"ok\":false,\"error\":\"sin \\\"pantalla\\\"\"}") == 0);
    CHECK(sp_build_device_ok(buf, sizeof buf, "", "{}") == -1);

    const sp_device_status_t st = {.volume = 70, .brightness = 40, .display = true, .firmware = "0.2.0", .rssi = -61, .uptime_s = 3600, .reminders = 3};
    CHECK(sp_build_status_json(buf, sizeof buf, &st) > 0);
    CHECK(strcmp(buf, "{\"volume\":70,\"brightness\":40,\"display\":true,\"firmware\":\"0.2.0\",\"rssi\":-61,\"uptimeS\":3600,\"offlineReminders\":3}") == 0);
}

static void test_volume(void)
{
    CHECK(sp_volume_gain_q15(0) == 0 && sp_volume_gain_q15(-5) == 0);
    CHECK(sp_volume_gain_q15(100) == 32768 && sp_volume_gain_q15(150) == 32768);
    CHECK(sp_volume_gain_q15(50) == 8192); /* curva cuadrática: la mitad suena a un cuarto */
    int16_t pcm[4] = {10000, -10000, 32767, -32768};
    sp_pcm16_apply_gain(pcm, 4, sp_volume_gain_q15(50));
    CHECK(pcm[0] == 2500 && pcm[1] == -2500 && pcm[2] == 8192 && pcm[3] == -8192);
    int16_t same[2] = {123, -456};
    sp_pcm16_apply_gain(same, 2, 32768);
    CHECK(same[0] == 123 && same[1] == -456);
    sp_pcm16_apply_gain(same, 2, 0);
    CHECK(same[0] == 0 && same[1] == 0);

    int16_t chime[16000];
    const size_t n = sp_chime_render(chime, 16000, 16000);
    CHECK(n == 14400); /* dos notas de 0,45 s */
    int peak = 0;
    for (size_t i = 0; i < n; i++) peak = abs(chime[i]) > peak ? abs(chime[i]) : peak;
    CHECK(peak > 8000 && peak <= 12000);
    CHECK(abs(chime[n - 1]) < 100); /* termina apagada, sin chasquido */
    CHECK(sp_chime_render(chime, 100, 16000) == 100);
    CHECK(sp_chime_render(chime, 100, 4000) == 0);

    char out[8];
    CHECK(sp_utf8_copy(out, sizeof out, "hola") == 4 && strcmp(out, "hola") == 0);
    CHECK(sp_utf8_copy(out, sizeof out, "canción!") == 7); /* "canció" son 7 bytes y entran */
    CHECK(sp_utf8_copy(out, 7, "canción") == 5 && strcmp(out, "canci") == 0); /* no corta la "ó" a la mitad */
    CHECK(sp_utf8_copy(out, sizeof out, NULL) == 0 && out[0] == '\0');
}

static void test_reminders(void)
{
    const int64_t now = 1797000000; /* 2026 */
    sp_reminders_t r;
    sp_rem_init(&r);
    CHECK(sp_rem_valid(&r));
    CHECK(!sp_clock_valid(1000) && sp_clock_valid(now));

    sp_reminder_t in[3];
    CHECK(sp_rem_make(&in[0], "rem_b@t2", now + 600, "Sacar la basura"));
    CHECK(sp_rem_make(&in[1], "rem_a@t1", now + 60, "Tomar agua con un texto muy largo que no entra entero en el equipo y se corta sin romper la última letra: ñandú"));
    CHECK(sp_rem_make(&in[2], "rem_c@t3", now + 7200, "Llamar a mamá"));
    CHECK(!sp_rem_make(&in[0], "", now, "x"));
    char long_id[80];
    memset(long_id, 'a', sizeof long_id - 1);
    long_id[sizeof long_id - 1] = '\0';
    sp_reminder_t bad;
    CHECK(!sp_rem_make(&bad, long_id, now, "x"));
    CHECK(strlen(in[1].text) < SP_REM_TEXT_LEN);

    CHECK(sp_rem_replace(&r, in, 3, 0) == 3);
    CHECK(strcmp(r.items[0].id, "rem_a@t1") == 0 && sp_rem_next_at(&r) == now + 60);

    sp_reminder_t due[4];
    /* Conectado: lo que vence lo dice el servidor. Se guarda un minuto por si la conexión estaba muerta. */
    CHECK(sp_rem_take_due(&r, now + 61, false, 1800, due, 4) == 0);
    CHECK(r.count == 3 && r.fired_count == 0);
    sp_reminders_t dead = r;
    CHECK(sp_rem_take_due(&dead, now + 90, true, 1800, due, 4) == 1 && strcmp(due[0].id, "rem_a@t1") == 0);
    sp_reminders_t told = r;
    sp_rem_told(&told, "rem_", now + 58);
    sp_rem_told(&told, "rem_otro", now + 58);
    CHECK(told.count == 3);
    sp_rem_told(&told, "rem_a", now + 58); /* el reloj del equipo puede ir un poco atrás */
    CHECK(told.count == 2);
    /* Al llegar la hora el servidor lo saca de la lista antes de decirlo: aquí se conserva. */
    sp_reminders_t kept = r;
    CHECK(sp_rem_replace(&kept, in + 3, 0, now + 90) == 1 && strcmp(kept.items[0].id, "rem_a@t1") == 0);
    CHECK(sp_rem_replace(&kept, kept.items, 1, now + 90) == 1);
    CHECK(sp_rem_take_due(&r, now + 60 + SP_REM_CONFIRM_S + 1, false, 1800, due, 4) == 0);
    CHECK(r.count == 2 && r.fired_count == 0);
    /* Sin conexión: suena y queda anotado para informarlo. */
    CHECK(sp_rem_take_due(&r, now + 601, true, 1800, due, 4) == 1);
    CHECK(strcmp(due[0].text, "Sacar la basura") == 0 && r.count == 1 && r.fired_count == 1);
    const char *ids[SP_REM_MAX];
    CHECK(sp_rem_fired(&r, ids, SP_REM_MAX) == 1 && strcmp(ids[0], "rem_b@t2") == 0);
    /* Si el servidor lo vuelve a mandar antes de enterarse, no se repite. */
    CHECK(sp_rem_replace(&r, in, 3, 0) == 2);
    /* Muy atrasado (el equipo estuvo apagado): se descarta sin sonar. */
    CHECK(sp_rem_take_due(&r, now + 7200 + 3600, true, 1800, due, 4) == 0);
    CHECK(r.count == 0 && r.fired_count == 1);
    /* Sin reloj no se decide nada. */
    CHECK(sp_rem_replace(&r, in, 3, 0) == 2);
    CHECK(sp_rem_take_due(&r, 5, true, 1800, due, 4) == 0 && r.count == 2);
    sp_rem_clear_fired(&r);
    CHECK(r.fired_count == 0 && sp_rem_fired(&r, ids, SP_REM_MAX) == 0);

    /* La lista de sonados no crece sin límite. */
    sp_reminder_t many[SP_REM_MAX + 4];
    for (int i = 0; i < SP_REM_MAX + 4; i++) {
        char id[32];
        snprintf(id, sizeof id, "rem_%02d@x", i);
        CHECK(sp_rem_make(&many[i], id, now + i, "x"));
    }
    CHECK(sp_rem_replace(&r, many, SP_REM_MAX + 4, 0) == SP_REM_MAX);
    CHECK(sp_rem_take_due(&r, now + 100, true, 1800, NULL, 0) == 0);
    CHECK(r.fired_count == SP_REM_MAX && r.count == 0);

    /* Datos rotos de NVS. */
    sp_reminders_t broken = r;
    broken.count = 99;
    CHECK(!sp_rem_valid(&broken));
    broken = r;
    broken.version = 7;
    CHECK(!sp_rem_valid(&broken));
}

static int lit(const uint8_t *fb)
{
    int n = 0;
    for (int y = 0; y < SP_FACE_H; y++) {
        for (int x = 0; x < SP_FACE_W; x++) n += sp_face_pixel(fb, x, y);
    }
    return n;
}

static void test_face(void)
{
    static uint8_t a[SP_FACE_BYTES], b[SP_FACE_BYTES];
    for (int f = SP_FACE_SLEEP; f <= SP_FACE_REMINDER; f++) {
        sp_face_render(a, (sp_face_t)f, 1000, false);
        CHECK(lit(a) > 50);
        CHECK(lit(a) < SP_FACE_W * SP_FACE_H / 2);
    }
    /* Parpadea: con los ojos cerrados hay menos pixeles encendidos. */
    sp_face_render(a, SP_FACE_IDLE, 1000, false);
    sp_face_render(b, SP_FACE_IDLE, 4050, false);
    CHECK(lit(b) < lit(a));
    /* La boca se mueve al hablar. */
    sp_face_render(a, SP_FACE_SPEAKING, 1000, false);
    sp_face_render(b, SP_FACE_SPEAKING, 1240, false);
    CHECK(memcmp(a, b, SP_FACE_BYTES) != 0);
    /* La campana chica aparece arriba a la derecha. */
    sp_face_render(a, SP_FACE_IDLE, 1000, false);
    sp_face_render(b, SP_FACE_IDLE, 1000, true);
    CHECK(lit(b) > lit(a));
    CHECK(!sp_face_pixel(a, 116, 6) && sp_face_pixel(b, 116, 6));
    /* Formato de páginas del SSD1306: el pixel (3, 10) es el bit 2 del byte 128 + 3. */
    memset(a, 0, sizeof a);
    a[128 + 3] = 1u << 2;
    CHECK(sp_face_pixel(a, 3, 10) && lit(a) == 1);
    CHECK(!sp_face_pixel(a, -1, 0) && !sp_face_pixel(a, 128, 0) && !sp_face_pixel(a, 0, 64));
}

int main(void)
{
    test_messages();
    test_states();
    test_audio();
    test_validation();
    test_form();
    test_device();
    test_volume();
    test_reminders();
    test_face();
    if (failures) {
        fprintf(stderr, "%d pruebas fallaron\n", failures);
        return 1;
    }
    puts("firmware: pruebas de proto.c, reminders.c y face.c OK");
    return 0;
}
