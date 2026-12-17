#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"

/*
 * Pantalla OLED SSD1306 de 128x64 por I2C (opcional: CONFIG_SP_DISPLAY_SSD1306).
 * Sin pantalla configurada o si no responde, todo esto no hace nada.
 */
esp_err_t sp_display_init(void);
bool sp_display_ready(void);
/* Manda un cuadro en el formato de páginas del SSD1306 (ver face.h). */
void sp_display_show(const uint8_t *fb);
/* 0 apaga la pantalla; 1-100 fija el contraste. */
void sp_display_set_brightness(int level);
