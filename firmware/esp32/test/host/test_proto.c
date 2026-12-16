/* Pruebas en la PC de la lógica pura del firmware: make -C firmware/esp32/test/host */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../../main/proto.h"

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

int main(void)
{
    test_messages();
    test_states();
    test_audio();
    test_validation();
    test_form();
    if (failures) {
        fprintf(stderr, "%d pruebas fallaron\n", failures);
        return 1;
    }
    puts("firmware: pruebas de proto.c OK");
    return 0;
}
