#include "ui.h"

#include <math.h>

#include "driver/gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "led_strip.h"
#include "sdkconfig.h"

static const char *TAG = "ui";
static led_strip_handle_t s_strip;
static volatile sp_ui_mode_t s_mode = SP_UI_BOOT;
static sp_button_cb_t s_on_button;

#define LONG_PRESS_MS 1500
#define TICK_MS 20

typedef struct {
    int gpio;
    int held_ms;
    bool long_sent;
} button_t;

static button_t s_buttons[3] = {
    {CONFIG_SP_BTN_APPROVE, 0, false},
    {CONFIG_SP_BTN_REJECT, 0, false},
    {CONFIG_SP_BTN_SETUP, 0, false},
};

static void set_all(uint8_t r, uint8_t g, uint8_t b, float level)
{
    if (!s_strip) return;
    const float k = level * CONFIG_SP_LED_BRIGHTNESS / 255.0f;
    for (int i = 0; i < CONFIG_SP_LED_COUNT; i++) {
        led_strip_set_pixel(s_strip, i, (uint32_t)(r * k), (uint32_t)(g * k), (uint32_t)(b * k));
    }
}

static void render(uint32_t t_ms)
{
    if (!s_strip) return;
    const float breath = 0.25f + 0.75f * (0.5f + 0.5f * sinf((float)t_ms / 600.0f));
    switch (s_mode) {
    case SP_UI_BOOT: set_all(255, 255, 255, 0.15f); break;
    case SP_UI_SETUP: set_all(150, 0, 255, breath); break;
    case SP_UI_OFFLINE: set_all(255, 0, 0, breath * 0.6f); break;
    case SP_UI_IDLE: set_all(0, 40, 255, 0.06f); break;
    case SP_UI_LISTENING: set_all(0, 255, 60, 1.0f); break;
    case SP_UI_SPEAKING: set_all(0, 90, 255, breath); break;
    case SP_UI_CONFIRM: set_all(255, 0, 160, ((t_ms / 400) % 2) ? 1.0f : 0.15f); break;
    case SP_UI_ERROR: set_all(255, 0, 0, 1.0f); break;
    case SP_UI_PENDING: set_all(255, 120, 0, ((t_ms / 700) % 2) ? 0.9f : 0.1f); break;
    case SP_UI_THINKING: {
        /* Un punto que gira (o respira si hay un solo LED). */
        if (CONFIG_SP_LED_COUNT == 1) {
            set_all(255, 140, 0, breath);
        } else {
            set_all(0, 0, 0, 0);
            int head = (int)((t_ms / 80) % CONFIG_SP_LED_COUNT);
            const float k = CONFIG_SP_LED_BRIGHTNESS / 255.0f;
            led_strip_set_pixel(s_strip, head, (uint32_t)(255 * k), (uint32_t)(140 * k), 0);
        }
        break;
    }
    }
    led_strip_refresh(s_strip);
}

static bool pressed(const button_t *b)
{
    return gpio_get_level(b->gpio) == 0; /* activos en bajo, con pull-up */
}

static void poll_buttons(void)
{
    for (int i = 0; i < 3; i++) {
        button_t *b = &s_buttons[i];
        if (pressed(b)) {
            b->held_ms += TICK_MS;
            if (b->held_ms >= LONG_PRESS_MS && !b->long_sent) {
                b->long_sent = true;
                if (s_on_button && i == 0) s_on_button(SP_BTN_APPROVE_LONG);
                if (s_on_button && i == 1) s_on_button(SP_BTN_REJECT_LONG);
                if (s_on_button && i == 2) s_on_button(SP_BTN_SETUP_LONG);
            }
        } else {
            if (b->held_ms >= 40 && !b->long_sent && s_on_button) {
                if (i == 0) s_on_button(SP_BTN_APPROVE_SHORT);
                if (i == 1) s_on_button(SP_BTN_REJECT_SHORT);
            }
            b->held_ms = 0;
            b->long_sent = false;
        }
    }
}

static void ui_task(void *arg)
{
    (void)arg;
    uint32_t t = 0;
    for (;;) {
        poll_buttons();
        if ((t % 40) == 0) render(t); /* ~25 cuadros por segundo */
        vTaskDelay(pdMS_TO_TICKS(TICK_MS));
        t += TICK_MS;
    }
}

esp_err_t sp_ui_init(sp_button_cb_t on_button)
{
    s_on_button = on_button;
    for (int i = 0; i < 3; i++) {
        gpio_config_t io = {
            .pin_bit_mask = 1ULL << s_buttons[i].gpio,
            .mode = GPIO_MODE_INPUT,
            .pull_up_en = GPIO_PULLUP_ENABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE,
        };
        ESP_ERROR_CHECK(gpio_config(&io));
    }

    led_strip_config_t strip = {
        .strip_gpio_num = CONFIG_SP_LED_GPIO,
        .max_leds = CONFIG_SP_LED_COUNT,
        .led_pixel_format = LED_PIXEL_FORMAT_GRB,
        .led_model = LED_MODEL_WS2812,
        .flags.invert_out = false,
    };
    led_strip_rmt_config_t rmt = {
        .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = 10 * 1000 * 1000,
        .flags.with_dma = false,
    };
    esp_err_t err = led_strip_new_rmt_device(&strip, &rmt, &s_strip);
    if (err != ESP_OK) ESP_LOGW(TAG, "LEDs no disponibles: %s", esp_err_to_name(err));
    xTaskCreate(ui_task, "ui", 3072, NULL, 3, NULL);
    return ESP_OK;
}

void sp_ui_set(sp_ui_mode_t mode)
{
    s_mode = mode;
}

bool sp_ui_setup_held_at_boot(void)
{
    gpio_config_t io = {
        .pin_bit_mask = 1ULL << CONFIG_SP_BTN_SETUP,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
    };
    gpio_config(&io);
    int held = 0;
    for (int i = 0; i < 150; i++) { /* 3 s */
        if (gpio_get_level(CONFIG_SP_BTN_SETUP) != 0) return false;
        vTaskDelay(pdMS_TO_TICKS(20));
        held += 20;
    }
    return held >= 3000;
}
