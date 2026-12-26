/* La máquina de estados del equipo contra dobles de audio, red, NVS y reloj (fake_device.c). */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "fake_device.h"

static int failures;
#define CHECK(cond)                                                    \
    do {                                                               \
        if (!(cond)) {                                                 \
            fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #cond); \
            failures++;                                                \
        }                                                              \
    } while (0)

#define T0 1797000000LL /* 2026 */

/* Servidor mínimo: acepta la conexión y anota lo que manda el equipo. */
typedef struct {
    fd_t d;
    bool up;           /* acepta conexiones */
    bool answer_ping;
    int connects, closes;
    char last[2048];   /* último mensaje de texto */
    char all[16384];   /* todos, separados por '\n' */
    size_t audio;      /* muestras de micrófono */
    size_t sound;      /* muestras que salieron por el parlante */
    int64_t last_sound_ms;
    int peak;
    char log[8192];
} rig_t;

static void on_connect(void *c)
{
    rig_t *r = c;
    r->connects++;
    if (r->up && r->d.link) fd_connected(&r->d);
    else fd_connect_failed(&r->d);
}
static void on_closed(void *c) { ((rig_t *)c)->closes++; }
static void on_ping(void *c)
{
    rig_t *r = c;
    if (r->answer_ping) fd_pong(&r->d);
}
static void on_text(void *c, const char *json, int len)
{
    rig_t *r = c;
    snprintf(r->last, sizeof r->last, "%.*s", len, json);
    const size_t n = strlen(r->all);
    snprintf(r->all + n, sizeof r->all - n, "%.*s\n", len, json);
}
static void on_audio(void *c, const int16_t *pcm, size_t samples) { (void)pcm; ((rig_t *)c)->audio += samples; }
static void on_speaker(void *c, const int16_t *pcm, size_t samples, int rate)
{
    rig_t *r = c;
    (void)rate;
    r->sound += samples;
    r->last_sound_ms = r->d.ms;
    for (size_t i = 0; i < samples; i++) r->peak = abs(pcm[i]) > r->peak ? abs(pcm[i]) : r->peak;
}
static void on_log(void *c, bool warning, const char *m)
{
    rig_t *r = c;
    (void)warning;
    const size_t n = strlen(r->log);
    snprintf(r->log + n, sizeof r->log - n, "%s\n", m);
}

static rig_t *rig_new(void)
{
    rig_t *r = calloc(1, sizeof *r);
    if (!r) abort();
    r->up = r->answer_ping = true;
    const fd_hooks_t hooks = {.ctx = r, .connect = on_connect, .closed = on_closed, .ping = on_ping, .text = on_text,
                              .audio = on_audio, .speaker = on_speaker, .log = on_log};
    const fd_config_t cfg = {.token = "spd_prueba123", .device_id = "sp-000001", .firmware = "0.1.0", .followup_ms = 8000,
                             .display = true, .leds = 12};
    fd_init(&r->d, &cfg, &hooks);
    return r;
}
static void rig_free(rig_t *r)
{
    fd_free(&r->d);
    free(r);
}
static void run(rig_t *r, int ms) { fd_run_to(&r->d, r->d.ms + ms); }
static void say(rig_t *r, const char *json) { fd_frame(&r->d, 1, true, strlen(json), 0, (const uint8_t *)json, strlen(json)); }
static void forget(rig_t *r) { r->all[0] = r->last[0] = '\0'; }
static bool sent(const rig_t *r, const char *text) { return strstr(r->all, text) != NULL; }

static rig_t *rig_ready(void)
{
    rig_t *r = rig_new();
    run(r, 50);
    say(r, "{\"type\":\"auth_ok\",\"sessionId\":\"x\",\"protocol\":1}");
    say(r, "{\"type\":\"state\",\"state\":\"idle\"}");
    run(r, 50);
    return r;
}

static void tap(rig_t *r, int button, int ms)
{
    fd_press(&r->d, button, true);
    run(r, ms);
    fd_press(&r->d, button, false);
    run(r, 40);
}

static void voice(rig_t *r, int ms)
{
    int16_t block[160];
    for (int i = 0; i < 160; i++) block[i] = (int16_t)((i % 20) < 10 ? 4000 : -4000);
    for (int i = 0; i < ms / 10; i++) fd_mic(&r->d, block, 160);
    run(r, ms);
}

/* Respuesta del servidor: `ms` de tono a 22050 Hz, toda junta. */
static void answer(rig_t *r, int ms)
{
    static int16_t pcm[2205];
    for (int i = 0; i < 2205; i++) pcm[i] = (int16_t)((i % 50) < 25 ? 10000 : -10000);
    say(r, "{\"type\":\"audio_start\",\"sampleRate\":22050,\"format\":\"pcm16\"}");
    for (int i = 0; i < ms / 100; i++) fd_frame(&r->d, 2, true, sizeof pcm, 0, (const uint8_t *)pcm, sizeof pcm);
}

static void remind(rig_t *r, const char *id, long long at, long long now)
{
    char json[256];
    snprintf(json, sizeof json, "{\"type\":\"reminders\",\"now\":%lld,\"items\":[{\"id\":\"%s\",\"at\":%lld,\"text\":\"Tomar agua\"}]}", now, id, at);
    say(r, json);
}

static void test_auth(void)
{
    rig_t *r = rig_new();
    CHECK(r->d.mode == SP_UI_OFFLINE);
    run(r, 10);
    CHECK(sent(r, "\"type\":\"auth\"") && sent(r, "\"token\":\"spd_prueba123\"") && sent(r, "\"display\"") && !sent(r, "\"fired\""));
    /* Sin autenticar, el botón no abre nada. */
    forget(r);
    tap(r, SP_BTN_APPROVE, 100);
    CHECK(!r->all[0]);
    say(r, "{\"type\":\"auth_ok\"}");
    run(r, 10);
    CHECK(r->d.mode == SP_UI_IDLE);
    /* El servidor se reinicia: vuelve a los 3 s. */
    fd_disconnected(&r->d);
    run(r, 2900);
    CHECK(r->connects == 1 && r->d.mode == SP_UI_OFFLINE);
    run(r, 200);
    CHECK(r->connects == 2);
    /* Token rechazado: rojo fijo y un intento por minuto. */
    say(r, "{\"type\":\"auth_error\",\"reason\":\"Token inválido\"}");
    fd_disconnected(&r->d);
    run(r, 59000);
    CHECK(r->connects == 2 && r->d.mode == SP_UI_ERROR);
    run(r, 1100);
    CHECK(r->connects == 3);
    say(r, "{\"type\":\"auth_ok\"}");
    run(r, 10);
    CHECK(r->d.mode == SP_UI_IDLE);
    CHECK(!strstr(r->log, "spd_prueba123")); /* el token no va a los registros */
    rig_free(r);
}

static void test_conversation(void)
{
    rig_t *r = rig_ready();
    forget(r);
    voice(r, 500);
    CHECK(r->audio == 0); /* sin conversación no sale audio del micrófono */
    fd_wake(&r->d);
    run(r, 10);
    CHECK(sent(r, "wake_word_detected") && sent(r, "\"vad\":true") && r->d.mode == SP_UI_LISTENING);
    voice(r, 2000);
    CHECK(r->audio >= 31000 && r->audio <= 33000 && r->d.mic_lost == 0);
    say(r, "{\"type\":\"state\",\"state\":\"listening\"}");
    say(r, "{\"type\":\"state\",\"state\":\"thinking\"}");
    run(r, 5);
    CHECK(r->d.mode == SP_UI_THINKING);
    run(r, 20000); /* pensando no se cierra, tarde lo que tarde */
    CHECK(r->d.mode == SP_UI_THINKING && !sent(r, "audio_end"));
    say(r, "{\"type\":\"state\",\"state\":\"speaking\"}");
    answer(r, 1000);
    run(r, 500);
    CHECK(r->d.mode == SP_UI_SPEAKING && r->sound > 0);
    run(r, 700);
    say(r, "{\"type\":\"state\",\"state\":\"listening\"}");
    run(r, 7900);
    CHECK(r->d.mode == SP_UI_LISTENING);
    run(r, 300);
    CHECK(r->d.mode == SP_UI_IDLE && sent(r, "audio_end"));
    rig_free(r);
}

static void test_buttons(void)
{
    rig_t *r = rig_ready();
    forget(r);
    tap(r, SP_BTN_APPROVE, 20); /* un rebote no cuenta */
    CHECK(!r->all[0]);
    tap(r, SP_BTN_APPROVE, 100);
    CHECK(sent(r, "audio_start"));
    say(r, "{\"type\":\"confirmation_required\",\"tool\":\"x\",\"args\":{}}");
    run(r, 5);
    CHECK(r->d.mode == SP_UI_CONFIRM);
    tap(r, SP_BTN_APPROVE, 100);
    CHECK(strcmp(r->last, "{\"type\":\"confirm\",\"decision\":\"approve\"}") == 0 && r->d.mode != SP_UI_CONFIRM);
    say(r, "{\"type\":\"confirmation_required\",\"tool\":\"x\",\"args\":{}}");
    run(r, 5);
    tap(r, SP_BTN_REJECT, 100);
    CHECK(strcmp(r->last, "{\"type\":\"confirm\",\"decision\":\"reject\"}") == 0);
    /* Rechazar corto corta lo que suena sin cerrar; largo, cierra. */
    answer(r, 3000);
    run(r, 200);
    tap(r, SP_BTN_REJECT, 100);
    CHECK(strcmp(r->last, "{\"type\":\"cancel\"}") == 0 && !sp_pq_playing(&r->d.play) && r->d.mode == SP_UI_LISTENING);
    tap(r, SP_BTN_REJECT, 1600);
    CHECK(strcmp(r->last, "{\"type\":\"audio_end\"}") == 0 && r->d.mode == SP_UI_IDLE);
    CHECK(r->d.resets == 0);
    tap(r, SP_BTN_SETUP, 1000);
    CHECK(r->d.resets == 0);
    tap(r, SP_BTN_SETUP, 1600);
    CHECK(r->d.resets == 1);
    rig_free(r);
}

static void test_pending(void)
{
    const char *pending = "{\"type\":\"pending\",\"count\":1,\"action\":{\"id\":\"act_1\",\"type\":\"publish_post\",\"summary\":\"Hola\",\"payloadHash\":\"h1\"}}";
    rig_t *r = rig_ready();
    say(r, pending);
    run(r, 5);
    CHECK(r->d.mode == SP_UI_PENDING);
    forget(r);
    tap(r, SP_BTN_REJECT, 100); /* corto y sin nada sonando: nada */
    CHECK(!r->all[0]);
    tap(r, SP_BTN_APPROVE, 3000); /* aunque se mantenga, decide una sola vez */
    CHECK(strcmp(r->all, "{\"type\":\"decide_pending\",\"id\":\"act_1\",\"decision\":\"approve\",\"payloadHash\":\"h1\"}\n") == 0);
    forget(r);
    tap(r, SP_BTN_APPROVE, 1600); /* ya decidida: nada hasta que el servidor mande otra */
    CHECK(!r->all[0]);
    say(r, pending);
    run(r, 5);
    tap(r, SP_BTN_REJECT, 1600);
    CHECK(sent(r, "\"decision\":\"reject\""));
    /* Con la conversación abierta no se decide la cola. */
    say(r, pending);
    fd_wake(&r->d);
    run(r, 5);
    forget(r);
    tap(r, SP_BTN_APPROVE, 1600);
    CHECK(!sent(r, "decide_pending"));
    tap(r, SP_BTN_REJECT, 1600);
    CHECK(!sent(r, "decide_pending") && sent(r, "audio_end"));
    /* Al desconectarse se olvida; un hash que no entra no se puede aprobar. */
    fd_disconnected(&r->d);
    run(r, 3200);
    say(r, "{\"type\":\"auth_ok\"}");
    run(r, 5);
    CHECK(r->d.mode == SP_UI_IDLE);
    char big[400];
    snprintf(big, sizeof big, "{\"type\":\"pending\",\"count\":1,\"action\":{\"id\":\"act_2\",\"payloadHash\":\"%0200d\"}}", 7);
    say(r, big);
    run(r, 5);
    CHECK(r->d.mode == SP_UI_IDLE);
    rig_free(r);
}

static void test_commands(void)
{
    rig_t *r = rig_ready();
    say(r, "{\"type\":\"device_command\",\"id\":\"c1\",\"name\":\"set_volume\",\"args\":{\"level\":35}}");
    run(r, 5);
    CHECK(strcmp(r->last, "{\"type\":\"device_result\",\"id\":\"c1\",\"ok\":true,\"result\":{\"volume\":35}}") == 0);
    say(r, "{\"type\":\"device_command\",\"id\":\"c2\",\"name\":\"set_brightness\",\"args\":{\"level\":0}}");
    run(r, 5);
    sp_rgb_t leds[12];
    fd_leds(&r->d, leds);
    CHECK(leds[0].b == 0 && r->d.nvs_brightness == 0);
    say(r, "{\"type\":\"device_command\",\"id\":\"c3\",\"name\":\"set_volume\",\"args\":{}}");
    run(r, 5);
    CHECK(sent(r, "\"id\":\"c3\",\"ok\":false"));
    say(r, "{\"type\":\"device_command\",\"id\":\"c4\",\"name\":\"formatear\",\"args\":{}}");
    say(r, "{\"type\":\"device_command\",\"name\":\"status\"}"); /* sin id no hay a quién responder */
    run(r, 5);
    CHECK(sent(r, "\"id\":\"c4\",\"ok\":false"));
    say(r, "{\"type\":\"device_command\",\"id\":\"c5\",\"name\":\"status\",\"args\":{}}");
    run(r, 5);
    CHECK(strstr(r->last, "\"volume\":35") && strstr(r->last, "\"rssi\":-55"));
    /* El volumen cambia lo que suena y sobrevive a un corte de luz. */
    fd_reboot(&r->d);
    CHECK(r->d.volume == 35 && r->d.brightness == 0);
    answer(r, 500); /* todavía sin conexión: no entra */
    run(r, 100);
    CHECK(r->sound == 0);
    say(r, "{\"type\":\"auth_ok\"}");
    answer(r, 500);
    run(r, 700);
    CHECK(r->peak > 1100 && r->peak < 1300); /* 10000 × 0,35² */
    rig_free(r);
}

static void test_playback(void)
{
    rig_t *r = rig_ready();
    answer(r, 5000);
    run(r, 1000);
    CHECK(r->sound > 21000 && r->sound <= 22050);
    /* Corte y respuesta nueva pegados: calla enseguida y no vuelve a sonar lo viejo. */
    say(r, "{\"type\":\"audio_stop\"}");
    const int64_t cut = r->d.ms;
    run(r, 200);
    CHECK(r->last_sound_ms - cut <= 30);
    const size_t before = r->sound;
    answer(r, 1000);
    run(r, 2000);
    CHECK(r->sound - before == 22050);
    /* Más de lo que entra: suena el principio entero y se avisa. */
    const size_t base = r->sound;
    answer(r, 20000);
    run(r, 21000);
    CHECK((r->sound - base) * 2 == SP_PLAY_BUFFER_BYTES);
    CHECK(strstr(r->log, "Cola del parlante llena"));
    /* Con el servidor caído se calla. */
    answer(r, 5000);
    run(r, 500);
    fd_disconnected(&r->d);
    const int64_t down = r->d.ms;
    run(r, 500);
    CHECK(r->last_sound_ms - down <= 30);
    CHECK(r->d.ev_lost == 0);
    rig_free(r);
}

static void test_frames(void)
{
    rig_t *r = rig_ready();
    const char *json = "{\"type\":\"state\",\"state\":\"thinking\"}";
    const uint8_t *b = (const uint8_t *)json;
    const size_t n = strlen(json);
    /* Marcos fragmentados y, dentro de cada uno, entregados en pedazos. */
    fd_frame(&r->d, 1, false, 10, 0, b, 4);
    fd_frame(&r->d, 1, false, 10, 4, b + 4, 6);
    fd_frame(&r->d, 9, true, 0, 0, NULL, 0); /* un ping en el medio no molesta */
    run(r, 5);
    CHECK(r->d.mode == SP_UI_IDLE);
    fd_frame(&r->d, 0, true, n - 10, 0, b + 10, n - 10);
    run(r, 5);
    CHECK(r->d.mode == SP_UI_THINKING);
    /* Audio partido en trozos impares. */
    static uint8_t pcm[22050 * 2];
    for (int i = 0; i < 22050; i++) {
        const int16_t v = (int16_t)((i % 50) < 25 ? 10000 : -10000);
        memcpy(pcm + 2 * i, &v, 2);
    }
    say(r, "{\"type\":\"audio_start\",\"sampleRate\":22050}");
    for (size_t at = 0; at < sizeof pcm;) {
        const size_t len = sizeof pcm - at < 777 ? sizeof pcm - at : 777;
        fd_frame(&r->d, at ? 0 : 2, at + len == sizeof pcm, len, 0, pcm + at, len);
        at += len;
    }
    run(r, 1200);
    CHECK(r->sound == 22050 && r->peak == 4900); /* 70 % de volumen; un byte corrido daría ruido fuerte */
    /* Basura y mensajes enormes: se ignoran y el siguiente entra bien. */
    say(r, "{\"type\":");
    say(r, "[]");
    say(r, "{\"type\":7}");
    say(r, "{\"type\":\"pending\",\"action\":\"x\"}");
    say(r, "{\"type\":\"reminders\",\"items\":[1,{\"id\":3},{\"id\":\"a\",\"at\":\"b\"}]}");
    static uint8_t huge[4096];
    memset(huge, 'a', sizeof huge);
    for (int i = 0; i < 5; i++) fd_frame(&r->d, i ? 0 : 1, i == 4, sizeof huge, 0, huge, sizeof huge);
    CHECK(strstr(r->log, "demasiado largo"));
    say(r, "{\"type\":\"state\",\"state\":\"idle\"}");
    run(r, 5);
    CHECK(r->d.mode == SP_UI_IDLE && r->d.app.reminders.count == 0);
    rig_free(r);
}

/* El servidor dice un aviso de principio a fin; `reminder` NULL si no es un recordatorio. */
static void tell(rig_t *r, const char *reminder, int ms)
{
    char json[160];
    if (reminder) snprintf(json, sizeof json, "{\"type\":\"announce\",\"id\":\"n\",\"text\":\"x\",\"reminderId\":\"%s\"}", reminder);
    say(r, reminder ? json : "{\"type\":\"announce\",\"id\":\"n\",\"text\":\"x\"}");
    say(r, "{\"type\":\"state\",\"state\":\"speaking\"}");
    answer(r, ms);
    run(r, ms + 200);
    say(r, "{\"type\":\"state\",\"state\":\"idle\"}");
}

/* Que el servidor esté hablando no significa que este recordatorio se haya oído. */
static void test_reminder_not_told(void)
{
    /* Dice otra cosa justo a la hora y se corta la red. */
    rig_t *r = rig_ready();
    remind(r, "rem_5@t", T0 + 5, T0);
    run(r, 5500);
    say(r, "{\"type\":\"reminders\",\"now\":1797000005,\"items\":[]}"); /* ya venció: no viene más en la lista */
    tell(r, NULL, 1000);
    tell(r, "rem_55", 1000);
    r->sound = 0;
    fd_link(&r->d, false);
    run(r, 60000);
    CHECK(r->sound == 14400 && r->d.nvs_reminders.fired_count == 1);
    rig_free(r);

    /* Se corta apenas empieza a decirlo. */
    r = rig_ready();
    remind(r, "rem_6@t", T0 + 5, T0);
    run(r, 5500);
    say(r, "{\"type\":\"announce\",\"id\":\"n\",\"text\":\"x\",\"reminderId\":\"rem_6\"}");
    say(r, "{\"type\":\"state\",\"state\":\"speaking\"}");
    run(r, 100);
    fd_link(&r->d, false);
    run(r, 60000);
    CHECK(r->sound == 14400 && r->d.nvs_reminders.fired_count == 1);
    rig_free(r);

    /* Más de media hora tarde ya no suena, ni se informa. */
    r = rig_ready();
    remind(r, "rem_7@t", T0 + 60, T0);
    run(r, 100);
    fd_disconnected(&r->d);
    r->up = false;
    r->d.wall_base_s += 60 + 1801;
    run(r, 5000);
    CHECK(r->sound == 0 && r->d.nvs_reminders.fired_count == 0 && r->d.nvs_reminders.count == 0);
    rig_free(r);
}

/* Lo que quedó a medias en una conexión no pasa a la siguiente. */
static void test_reconnect_clean(void)
{
    rig_t *r = rig_ready();
    fd_wake(&r->d);
    voice(r, 500);
    CHECK(r->d.mode == SP_UI_LISTENING && r->d.streaming);
    const char *half = "{\"type\":\"sta";
    fd_frame(&r->d, 1, false, strlen(half), 0, (const uint8_t *)half, strlen(half));
    fd_disconnected(&r->d);
    run(r, 100);
    CHECK(!r->d.streaming && r->d.mode == SP_UI_OFFLINE);
    r->audio = 0;
    voice(r, 3500); /* vuelve en 3 s, con la persona todavía hablando */
    const char *rest = "{\"type\":\"auth_ok\"}";
    fd_frame(&r->d, 0, true, strlen(rest), 0, (const uint8_t *)rest, strlen(rest)); /* continuación de nada: se ignora */
    run(r, 100);
    CHECK(r->d.mode == SP_UI_OFFLINE);
    say(r, rest);
    voice(r, 1000);
    CHECK(r->d.mode == SP_UI_IDLE && r->audio == 0); /* el micrófono no queda abierto solo */
    rig_free(r);
}

static void test_reminders(void)
{
    rig_t *r = rig_ready();
    remind(r, "rem_1@t", T0 + 20, T0);
    run(r, 100);
    CHECK(r->d.nvs_reminders.count == 1);
    /* Se cae el servidor; suena a la hora, una vez. */
    r->up = false;
    fd_disconnected(&r->d);
    run(r, 25000);
    CHECK(r->sound == 14400 && r->d.mode == SP_UI_REMINDER && r->d.bell);
    CHECK(r->d.nvs_reminders.fired_count == 1);
    forget(r);
    tap(r, SP_BTN_APPROVE, 100); /* apaga el aviso, no abre nada */
    CHECK(r->d.mode == SP_UI_OFFLINE && !r->all[0] && r->d.bell);
    /* Se corta la luz antes de volver: igual se informa, y no suena otra vez. */
    fd_reboot(&r->d);
    CHECK(r->d.bell);
    r->up = true;
    run(r, 3100);
    CHECK(sent(r, "\"fired\":[\"rem_1@t\"]"));
    say(r, "{\"type\":\"auth_ok\"}");
    remind(r, "rem_1@t", T0 + 20, T0 + 30);
    run(r, 5000);
    CHECK(r->sound == 14400 && !r->d.bell && r->d.nvs_reminders.fired_count == 0);
    forget(r);
    fd_disconnected(&r->d);
    run(r, 3100);
    CHECK(sent(r, "\"auth\"") && !sent(r, "fired"));
    rig_free(r);

    /* Conectado, lo dice el servidor: el equipo no suena. */
    r = rig_ready();
    remind(r, "rem_2@t", T0 + 5, T0);
    run(r, 5500);
    tell(r, "rem_2", 1000);
    run(r, 3000);
    CHECK(r->d.nvs_reminders.count == 0 && r->sound == 22050);
    r->sound = 0;
    fd_disconnected(&r->d);
    r->up = false;
    run(r, 10000);
    CHECK(r->sound == 0);
    rig_free(r);
}

/* El Wi-Fi se corta sin avisar justo antes de la hora: el servidor habla con un equipo que ya no está. */
static void test_reminder_in_silent_cut(void)
{
    rig_t *r = rig_ready();
    remind(r, "rem_3@t", T0 + 10, T0);
    run(r, 5000);
    fd_link(&r->d, false);
    run(r, 200);
    CHECK(r->d.mode == SP_UI_OFFLINE); /* se nota enseguida aunque la conexión siga "abierta" */
    run(r, 60000);
    CHECK(r->closes == 1);
    CHECK(r->sound == 14400);
    CHECK(r->d.nvs_reminders.fired_count == 1);
    rig_free(r);

    /* Un parpadeo del Wi-Fi que no corta la conexión: lo dice el servidor, el equipo no lo repite. */
    r = rig_ready();
    remind(r, "rem_4@t", T0 + 10, T0);
    run(r, 9000);
    fd_link(&r->d, false);
    run(r, 3000);
    fd_link(&r->d, true);
    tell(r, "rem_4", 1000);
    run(r, 120000);
    CHECK(r->sound == 22050 && r->closes == 0 && r->d.nvs_reminders.fired_count == 0);
    rig_free(r);
}

/* La red se atasca mientras la persona habla: no se corta la conversación ni se pierde lo que dijo. */
static void test_stall_while_talking(void)
{
    rig_t *r = rig_ready();
    fd_wake(&r->d);
    voice(r, 1000);
    fd_link(&r->d, false);
    voice(r, 1500);
    fd_link(&r->d, true);
    voice(r, 1000);
    CHECK(r->closes == 0 && r->d.mic_lost == 0);
    CHECK(r->audio >= 3400 * 16 && r->d.mode == SP_UI_LISTENING);
    rig_free(r);
    /* Cancelar durante el atasco no se pierde ni frena al equipo, y el audio que esperaba ya no sale. */
    r = rig_ready();
    fd_wake(&r->d);
    voice(r, 500);
    fd_link(&r->d, false);
    voice(r, 1500);
    forget(r);
    tap(r, SP_BTN_REJECT, 1600);
    CHECK(!r->d.streaming);
    fd_link(&r->d, true);
    run(r, 100);
    CHECK(sent(r, "\"cancel\"") && sent(r, "\"audio_end\"") && r->closes == 0);
    CHECK(r->d.txq_len == 0);
    rig_free(r);
    /* Si no vuelve, se da por perdida y se reconecta. */
    r = rig_ready();
    fd_wake(&r->d);
    voice(r, 500);
    fd_link(&r->d, false);
    voice(r, 12000);
    CHECK(r->closes == 1 && r->d.mode == SP_UI_OFFLINE);
    fd_link(&r->d, true);
    run(r, 3200);
    CHECK(r->connects >= 2);
    rig_free(r);
}

static void test_model(void)
{
    sp_rgb_t leds[12];
    for (int m = SP_UI_BOOT; m <= SP_UI_REMINDER; m++) {
        for (uint32_t t = 0; t < 4000; t += 40) {
            sp_leds_render(leds, 12, (sp_ui_mode_t)m, t, 60, 100);
            for (int i = 0; i < 12; i++) CHECK(leds[i].r <= 60 && leds[i].g <= 60 && leds[i].b <= 60);
        }
        CHECK(sp_face_for_mode((sp_ui_mode_t)m) <= SP_FACE_REMINDER);
    }
    sp_leds_render(leds, 12, SP_UI_THINKING, 80 * 5, 60, 100);
    CHECK(leds[5].r == 60 && leds[4].r == 0);
    sp_leds_render(leds, 1, SP_UI_THINKING, 0, 60, 100);
    CHECK(leds[0].r > 0);
}

int main(void)
{
    test_auth();
    test_conversation();
    test_buttons();
    test_pending();
    test_commands();
    test_playback();
    test_frames();
    test_reminders();
    test_reminder_not_told();
    test_reconnect_clean();
    test_reminder_in_silent_cut();
    test_stall_while_talking();
    test_model();
    if (failures) {
        fprintf(stderr, "%d comprobaciones fallaron\n", failures);
        return 1;
    }
    puts("firmware: pruebas de app_logic.c, voice_rx.c y ui_model.c OK");
    return 0;
}
