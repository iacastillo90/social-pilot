/* LEDs, botones y pantalla falsos para QEMU (CONFIG_SP_QEMU): solo registran el modo. */
#include "esp_log.h"
#include "ui.h"

static const char *TAG = "ui-qemu";
static sp_ui_mode_t s_mode = SP_UI_BOOT;
static int s_brightness = 100;

esp_err_t sp_ui_init(sp_button_cb_t on_button)
{
    (void)on_button;
    return ESP_OK;
}

void sp_ui_set(sp_ui_mode_t mode)
{
    if (mode == s_mode) return;
    s_mode = mode;
    ESP_LOGI(TAG, "LED modo %d", (int)mode);
}

void sp_ui_set_brightness(int level)
{
    s_brightness = level;
}

int sp_ui_brightness(void)
{
    return s_brightness;
}

void sp_ui_set_bell(bool on)
{
    (void)on;
}

bool sp_ui_has_display(void)
{
    return false;
}

bool sp_ui_setup_held_at_boot(void)
{
    return false;
}
