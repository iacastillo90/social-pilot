#pragma once
#include <stdbool.h>

#include "esp_err.h"

#include "ui_types.h"

typedef void (*sp_button_cb_t)(sp_button_event_t event);

esp_err_t sp_ui_init(sp_button_cb_t on_button);
void sp_ui_set(sp_ui_mode_t mode);
/* Brillo de los LEDs y la pantalla, de 0 (apagados) a 100 (el máximo de Kconfig). */
void sp_ui_set_brightness(int level);
int sp_ui_brightness(void);
/* Campana chica en la pantalla: hay recordatorios que sonaron sin conexión. */
void sp_ui_set_bell(bool on);
/* Hay una pantalla conectada que muestra la cara. */
bool sp_ui_has_display(void);
/* Botón de configuración apretado al encender (para volver al portal). */
bool sp_ui_setup_held_at_boot(void);
