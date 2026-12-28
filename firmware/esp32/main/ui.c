#include "ui.h"

#include "display.h"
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
static volatile int s_brightness = 100;
static volatile bool s_bell;
static uint8_t s_fb[SP_FACE_BYTES];

static const int s_gpio[SP_BTN_COUNT] = {CONFIG_SP_BTN_APPROVE, CONFIG_SP_BTN_REJECT, CONFIG_SP_BTN_SETUP};
static sp_button_state_t s_buttons[SP_BTN_COUNT];

static void render(uint32_t t_ms)
{
    if (!s_strip) return;
    static sp_rgb_t leds[CONFIG_SP_LED_COUNT];
    sp_leds_render(leds, CONFIG_SP_LED_COUNT, s_mode, t_ms, CONFIG_SP_LED_BRIGHTNESS, s_brightness);
    for (int i = 0; i < CONFIG_SP_LED_COUNT; i++) led_strip_set_pixel(s_strip, i, leds[i].r, leds[i].g, leds[i].b);
    led_strip_refresh(s_strip);
}

static void render_face(uint32_t t_ms)
{
    if (!sp_display_ready() || s_brightness == 0) return;
    sp_face_render(s_fb, sp_face_for_mode(s_mode), t_ms, s_bell);
    sp_display_show(s_fb);
}

static void poll_buttons(void)
{
    for (int i = 0; i < SP_BTN_COUNT; i++) {
        const bool pressed = gpio_get_level(s_gpio[i]) == 0; /* activos en bajo, con pull-up */
        const sp_button_event_t event = sp_button_poll(&s_buttons[i], i, pressed);
        if (event != SP_BTN_NONE && s_on_button) s_on_button(event);
    }
}

static void ui_task(void *arg)
{
    (void)arg;
    uint32_t t = 0;
    for (;;) {
        poll_buttons();
        if ((t % 40) == 0) render(t); /* ~25 cuadros por segundo */
        if ((t % 100) == 0) render_face(t); /* 10 por segundo: el I2C tarda unos 25 ms por cuadro */
        vTaskDelay(pdMS_TO_TICKS(SP_BTN_TICK_MS));
        t += SP_BTN_TICK_MS;
    }
}

esp_err_t sp_ui_init(sp_button_cb_t on_button)
{
    s_on_button = on_button;
    for (int i = 0; i < SP_BTN_COUNT; i++) {
        gpio_config_t io = {
            .pin_bit_mask = 1ULL << s_gpio[i],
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
    sp_display_init(); /* opcional: sin pantalla, solo LEDs */
    xTaskCreate(ui_task, "ui", 4096, NULL, 3, NULL);
    return ESP_OK;
}

void sp_ui_set(sp_ui_mode_t mode)
{
    s_mode = mode;
}

void sp_ui_set_brightness(int level)
{
    if (level < 0) level = 0;
    if (level > 100) level = 100;
    s_brightness = level;
    sp_display_set_brightness(level);
}

int sp_ui_brightness(void)
{
    return s_brightness;
}

void sp_ui_set_bell(bool on)
{
    s_bell = on;
}

bool sp_ui_has_display(void)
{
    return sp_display_ready();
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
