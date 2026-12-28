#include "ui_model.h"

#include <math.h>

static void fill(sp_rgb_t *out, int count, int r, int g, int b, float k)
{
    for (int i = 0; i < count; i++) {
        out[i] = (sp_rgb_t){(uint8_t)((float)r * k), (uint8_t)((float)g * k), (uint8_t)((float)b * k)};
    }
}

void sp_leds_render(sp_rgb_t *out, int count, sp_ui_mode_t mode, uint32_t t_ms, int max, int brightness)
{
    const float full = (float)(max * brightness) / (255.0f * 100.0f);
    const float breath = 0.25f + 0.75f * (0.5f + 0.5f * sinf((float)t_ms / 600.0f));
    switch (mode) {
    case SP_UI_BOOT: fill(out, count, 255, 255, 255, 0.15f * full); break;
    case SP_UI_SETUP: fill(out, count, 150, 0, 255, breath * full); break;
    case SP_UI_OFFLINE: fill(out, count, 255, 0, 0, breath * 0.6f * full); break;
    case SP_UI_IDLE: fill(out, count, 0, 40, 255, 0.06f * full); break;
    case SP_UI_LISTENING: fill(out, count, 0, 255, 60, full); break;
    case SP_UI_SPEAKING: fill(out, count, 0, 90, 255, breath * full); break;
    case SP_UI_CONFIRM: fill(out, count, 255, 0, 160, (((t_ms / 400) % 2) ? 1.0f : 0.15f) * full); break;
    case SP_UI_ERROR: fill(out, count, 255, 0, 0, full); break;
    case SP_UI_PENDING: fill(out, count, 255, 120, 0, (((t_ms / 700) % 2) ? 0.9f : 0.1f) * full); break;
    case SP_UI_REMINDER: fill(out, count, 255, 200, 0, (((t_ms / 250) % 4) < 2 ? 1.0f : 0.2f) * full); break;
    case SP_UI_THINKING:
        /* Un punto que gira (o respira si hay un solo LED). */
        if (count == 1) {
            fill(out, count, 255, 140, 0, breath * full);
        } else {
            fill(out, count, 0, 0, 0, 0);
            fill(&out[(t_ms / 80) % (uint32_t)count], 1, 255, 140, 0, full);
        }
        break;
    }
}

sp_face_t sp_face_for_mode(sp_ui_mode_t mode)
{
    switch (mode) {
    case SP_UI_BOOT: return SP_FACE_SLEEP;
    case SP_UI_SETUP: return SP_FACE_SETUP;
    case SP_UI_OFFLINE: return SP_FACE_SLEEP;
    case SP_UI_IDLE: return SP_FACE_IDLE;
    case SP_UI_LISTENING: return SP_FACE_LISTENING;
    case SP_UI_THINKING: return SP_FACE_THINKING;
    case SP_UI_SPEAKING: return SP_FACE_SPEAKING;
    case SP_UI_CONFIRM: return SP_FACE_CONFIRM;
    case SP_UI_ERROR: return SP_FACE_ERROR;
    case SP_UI_PENDING: return SP_FACE_PENDING;
    case SP_UI_REMINDER: return SP_FACE_REMINDER;
    }
    return SP_FACE_IDLE;
}

sp_button_event_t sp_button_poll(sp_button_state_t *b, int button, bool pressed)
{
    static const sp_button_event_t on_short[SP_BTN_COUNT] = {SP_BTN_APPROVE_SHORT, SP_BTN_REJECT_SHORT, SP_BTN_NONE};
    static const sp_button_event_t on_long[SP_BTN_COUNT] = {SP_BTN_APPROVE_LONG, SP_BTN_REJECT_LONG, SP_BTN_SETUP_LONG};
    if (pressed) {
        if (b->long_sent) return SP_BTN_NONE;
        b->held_ms += SP_BTN_TICK_MS;
        if (b->held_ms < SP_BTN_LONG_MS) return SP_BTN_NONE;
        b->long_sent = true;
        return on_long[button];
    }
    const bool is_short = b->held_ms >= SP_BTN_DEBOUNCE_MS && !b->long_sent;
    b->held_ms = 0;
    b->long_sent = false;
    return is_short ? on_short[button] : SP_BTN_NONE;
}
