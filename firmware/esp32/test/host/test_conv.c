/* Máquina de estados de la conversación (main/conv.c), con dobles del hardware y del reloj. */
#include <stdio.h>
#include <string.h>

#include "../../main/conv.h"

static int failures;
#define CHECK(cond)                                                    \
    do {                                                               \
        if (!(cond)) {                                                 \
            fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #cond); \
            failures++;                                                \
        }                                                              \
    } while (0)

/* Doble del hardware: guarda lo que se mandó y deja fijar el reloj y el parlante. */
typedef struct {
    char sent[32][256];
    int nsent;
    bool streaming;
    bool playing;
    int stops;
    int64_t now;
    int64_t speech;
    bool fail_send;
} fake_t;

static bool f_send(void *ctx, const char *buf, int len)
{
    fake_t *f = ctx;
    if (f->fail_send) return false;
    if (f->nsent < 32) {
        snprintf(f->sent[f->nsent], sizeof f->sent[0], "%.*s", len, buf);
        f->nsent++;
    }
    return true;
}
static void f_stream(void *ctx, bool on) { ((fake_t *)ctx)->streaming = on; }
static void f_stop(void *ctx)
{
    fake_t *f = ctx;
    f->stops++;
    f->playing = false;
}
static bool f_playing(void *ctx) { return ((fake_t *)ctx)->playing; }
static int64_t f_speech(void *ctx) { return ((fake_t *)ctx)->speech; }
static int64_t f_now(void *ctx) { return ((fake_t *)ctx)->now; }

static fake_t F;
static sp_conv_t C;

static void setup(void)
{
    memset(&F, 0, sizeof F);
    F.now = 1000000;
    const sp_conv_io_t io = {&F, f_send, f_stream, f_stop, f_playing, f_speech, f_now, NULL};
    sp_conv_init(&C, &io, 8000000);
}

/* ¿Se mandó un mensaje de este tipo desde el número `from`? */
static int sent_type(const char *type, int from)
{
    char needle[64];
    snprintf(needle, sizeof needle, "\"type\":\"%s\"", type);
    int count = 0;
    for (int i = from; i < F.nsent; i++)
        if (strstr(F.sent[i], needle)) count++;
    return count;
}

static void test_offline_and_auth(void)
{
    setup();
    CHECK(sp_conv_ui(&C) == SP_UI_OFFLINE);
    sp_conv_button(&C, SP_BTN_APPROVE_SHORT); /* sin servidor no abre nada */
    CHECK(!C.active && F.nsent == 0 && !F.streaming);
    sp_conv_auth_ok(&C);
    CHECK(sp_conv_ui(&C) == SP_UI_IDLE);
    sp_conv_auth_error(&C);
    CHECK(sp_conv_ui(&C) == SP_UI_ERROR);
}

static void test_conversation_and_followup(void)
{
    setup();
    sp_conv_auth_ok(&C);
    sp_conv_start(&C);
    CHECK(C.active && F.streaming);
    CHECK(sent_type("wake_word_detected", 0) == 1 && sent_type("audio_start", 0) == 1);
    CHECK(strstr(F.sent[1], "\"vad\":true") != NULL);
    sp_conv_start(&C); /* dos veces no abre dos */
    CHECK(sent_type("audio_start", 0) == 1);
    sp_conv_state(&C, SP_STATE_LISTENING);
    CHECK(sp_conv_ui(&C) == SP_UI_LISTENING);
    sp_conv_state(&C, SP_STATE_THINKING);
    CHECK(sp_conv_ui(&C) == SP_UI_THINKING);
    sp_conv_state(&C, SP_STATE_SPEAKING);
    F.playing = true;
    F.now += 20000000;
    CHECK(!sp_conv_tick(&C)); /* mientras habla no se cierra */
    CHECK(sp_conv_ui(&C) == SP_UI_SPEAKING);
    F.playing = false;
    sp_conv_state(&C, SP_STATE_LISTENING);
    F.now += 7000000;
    CHECK(!sp_conv_tick(&C));
    F.speech = F.now; /* la persona habló: cuenta como actividad */
    F.now += 7000000;
    CHECK(!sp_conv_tick(&C));
    F.now += 2000000;
    const int before = F.nsent;
    CHECK(sp_conv_tick(&C));
    CHECK(!C.active && !F.streaming && sent_type("audio_end", before) == 1);
    CHECK(sp_conv_ui(&C) == SP_UI_IDLE);
}

static void test_confirm_buttons(void)
{
    setup();
    sp_conv_auth_ok(&C);
    sp_conv_start(&C);
    sp_conv_confirm_required(&C);
    CHECK(sp_conv_ui(&C) == SP_UI_CONFIRM);
    F.now += 30000000;
    CHECK(!sp_conv_tick(&C)); /* esperando la decisión no se cierra */
    int before = F.nsent;
    sp_conv_button(&C, SP_BTN_APPROVE_SHORT);
    CHECK(sent_type("confirm", before) == 1 && strstr(F.sent[before], "approve") && !C.confirm_pending);
    sp_conv_confirm_required(&C);
    before = F.nsent;
    sp_conv_button(&C, SP_BTN_REJECT_SHORT);
    CHECK(sent_type("confirm", before) == 1 && strstr(F.sent[before], "reject"));
    /* Si el aviso de confirmar no sale, sigue esperando. */
    sp_conv_confirm_required(&C);
    F.fail_send = true;
    sp_conv_button(&C, SP_BTN_APPROVE_SHORT);
    CHECK(C.confirm_pending);
    F.fail_send = false;
    /* El próximo "pensando" es la decisión ya tomada (por voz). */
    sp_conv_state(&C, SP_STATE_THINKING);
    CHECK(!C.confirm_pending);
}

static void test_reject_cancels(void)
{
    setup();
    sp_conv_auth_ok(&C);
    sp_conv_start(&C);
    F.playing = true;
    int before = F.nsent;
    sp_conv_button(&C, SP_BTN_REJECT_SHORT);
    CHECK(sent_type("cancel", before) == 1 && F.stops == 1 && C.active);
    before = F.nsent;
    sp_conv_button(&C, SP_BTN_REJECT_LONG);
    CHECK(sent_type("cancel", before) == 1 && sent_type("audio_end", before) == 1 && !C.active);
    /* Sin conversación ni audio, Rechazar corto no manda nada. */
    before = F.nsent;
    sp_conv_button(&C, SP_BTN_REJECT_SHORT);
    CHECK(F.nsent == before);
}

static void test_pending_queue(void)
{
    setup();
    sp_conv_auth_ok(&C);
    sp_conv_pending(&C, "a1", "hash-a1");
    CHECK(sp_conv_ui(&C) == SP_UI_PENDING);
    /* Con la conversación abierta, el apretón largo no decide. */
    sp_conv_start(&C);
    int before = F.nsent;
    sp_conv_button(&C, SP_BTN_APPROVE_LONG);
    CHECK(sent_type("decide_pending", before) == 0);
    sp_conv_end(&C);
    before = F.nsent;
    sp_conv_button(&C, SP_BTN_APPROVE_LONG);
    CHECK(sent_type("decide_pending", before) == 1);
    CHECK(strstr(F.sent[before], "\"id\":\"a1\"") && strstr(F.sent[before], "hash-a1") && strstr(F.sent[before], "approve"));
    sp_conv_button(&C, SP_BTN_APPROVE_LONG); /* doble pulsación: ya no hay nada que decidir */
    CHECK(sent_type("decide_pending", before) == 1);
    CHECK(sp_conv_ui(&C) == SP_UI_IDLE);
    sp_conv_pending(&C, "a2", "hash-a2");
    before = F.nsent;
    sp_conv_button(&C, SP_BTN_REJECT_LONG);
    CHECK(sent_type("decide_pending", before) == 1 && strstr(F.sent[before], "reject"));
    /* Al cortarse la conexión se olvida la cola: el servidor la manda de nuevo. */
    sp_conv_pending(&C, "a3", "hash-a3");
    sp_conv_disconnected(&C);
    CHECK(C.pending_id[0] == '\0' && sp_conv_ui(&C) == SP_UI_OFFLINE);
}

static void test_reminder_alert(void)
{
    setup();
    sp_conv_set_alert(&C, true);
    CHECK(sp_conv_ui(&C) == SP_UI_REMINDER); /* se ve aunque no haya red */
    sp_conv_auth_ok(&C);
    CHECK(sp_conv_ui(&C) == SP_UI_IDLE); /* al volver, el servidor lo dice */
    sp_conv_set_alert(&C, true);
    F.playing = true;
    sp_conv_button(&C, SP_BTN_APPROVE_SHORT); /* solo la apaga, no abre conversación */
    CHECK(!C.reminder_alert && !C.active && F.stops == 1 && F.nsent == 0);
    CHECK(sp_conv_button(&C, SP_BTN_SETUP_LONG) == SP_CONV_RESET_SETUP);
}

static void test_disconnect_closes_mic(void)
{
    setup();
    sp_conv_auth_ok(&C);
    sp_conv_start(&C);
    sp_conv_confirm_required(&C);
    sp_conv_disconnected(&C);
    CHECK(!C.active && !F.streaming && !C.confirm_pending && C.server_state == SP_STATE_IDLE);
    sp_conv_state(&C, SP_STATE_UNKNOWN);
    CHECK(C.server_state == SP_STATE_IDLE);
}

int main(void)
{
    test_offline_and_auth();
    test_conversation_and_followup();
    test_confirm_buttons();
    test_reject_cancels();
    test_pending_queue();
    test_reminder_alert();
    test_disconnect_closes_mic();
    if (failures) {
        fprintf(stderr, "conv.c: %d fallas\n", failures);
        return 1;
    }
    puts("firmware: pruebas de conv.c OK");
    return 0;
}
