#include "display.h"

#include "sdkconfig.h"

#if CONFIG_SP_DISPLAY_SSD1306

#include "driver/i2c_master.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_panel_ssd1306.h"
#include "esp_log.h"
#include "face.h"

static const char *TAG = "pantalla";
static esp_lcd_panel_io_handle_t s_io;
static esp_lcd_panel_handle_t s_panel;
static bool s_on = true;

esp_err_t sp_display_init(void)
{
    i2c_master_bus_handle_t bus = NULL;
    const i2c_master_bus_config_t bus_cfg = {
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .i2c_port = I2C_NUM_0,
        .sda_io_num = CONFIG_SP_DISPLAY_SDA,
        .scl_io_num = CONFIG_SP_DISPLAY_SCL,
        .flags.enable_internal_pullup = true,
    };
    esp_err_t err = i2c_new_master_bus(&bus_cfg, &bus);
    if (err != ESP_OK) goto fail;
    /* Sin pantalla conectada, no se sigue: los LEDs muestran lo mismo. */
    err = i2c_master_probe(bus, CONFIG_SP_DISPLAY_ADDR, 50);
    if (err != ESP_OK) goto fail;

    const esp_lcd_panel_io_i2c_config_t io_cfg = {
        .dev_addr = CONFIG_SP_DISPLAY_ADDR,
        .scl_speed_hz = 400 * 1000,
        .control_phase_bytes = 1,
        .lcd_cmd_bits = 8,
        .lcd_param_bits = 8,
        .dc_bit_offset = 6,
    };
    err = esp_lcd_new_panel_io_i2c(bus, &io_cfg, &s_io);
    if (err != ESP_OK) goto fail;
    esp_lcd_panel_ssd1306_config_t ssd = {.height = SP_FACE_H};
    const esp_lcd_panel_dev_config_t panel_cfg = {
        .bits_per_pixel = 1,
        .reset_gpio_num = -1,
        .vendor_config = &ssd,
    };
    err = esp_lcd_new_panel_ssd1306(s_io, &panel_cfg, &s_panel);
    if (err == ESP_OK) err = esp_lcd_panel_reset(s_panel);
    if (err == ESP_OK) err = esp_lcd_panel_init(s_panel);
    if (err == ESP_OK) err = esp_lcd_panel_disp_on_off(s_panel, true);
    if (err != ESP_OK) goto fail;
    ESP_LOGI(TAG, "Pantalla SSD1306 lista");
    return ESP_OK;

fail:
    ESP_LOGW(TAG, "Sin pantalla (%s): sigo con los LEDs", esp_err_to_name(err));
    s_panel = NULL;
    return err;
}

bool sp_display_ready(void)
{
    return s_panel != NULL;
}

void sp_display_show(const uint8_t *fb)
{
    if (!s_panel || !s_on) return;
    esp_lcd_panel_draw_bitmap(s_panel, 0, 0, SP_FACE_W, SP_FACE_H, fb);
}

void sp_display_set_brightness(int level)
{
    if (!s_panel) return;
    const bool on = level > 0;
    if (on != s_on) {
        esp_lcd_panel_disp_on_off(s_panel, on);
        s_on = on;
    }
    if (on) {
        /* Contraste del SSD1306 (comando 0x81): de 1 a 255. */
        const uint8_t contrast = (uint8_t)(1 + (level * 254) / 100);
        esp_lcd_panel_io_tx_param(s_io, 0x81, &contrast, 1);
    }
}

#else

esp_err_t sp_display_init(void)
{
    return ESP_ERR_NOT_SUPPORTED;
}

bool sp_display_ready(void)
{
    return false;
}

void sp_display_show(const uint8_t *fb)
{
    (void)fb;
}

void sp_display_set_brightness(int level)
{
    (void)level;
}

#endif
