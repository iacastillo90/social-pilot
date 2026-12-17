#pragma once
#include <stdbool.h>

#include "esp_err.h"

/* Lo que muestran los LEDs. */
typedef enum {
    SP_UI_BOOT = 0,     /* blanco tenue */
    SP_UI_SETUP,        /* violeta respirando: portal de configuración */
    SP_UI_OFFLINE,      /* rojo respirando: sin Wi-Fi o sin servidor */
    SP_UI_IDLE,         /* apagado con un punto tenue: espera la palabra de activación */
    SP_UI_LISTENING,    /* verde */
    SP_UI_THINKING,     /* ámbar girando */
    SP_UI_SPEAKING,     /* azul */
    SP_UI_CONFIRM,      /* magenta parpadeando: espera Aprobar o Rechazar */
    SP_UI_ERROR,        /* rojo fijo: el servidor rechazó el token */
    SP_UI_PENDING,      /* ámbar parpadeando: una acción de la cola espera aprobación */
    SP_UI_REMINDER,     /* amarillo latiendo: sonó un recordatorio sin conexión */
} sp_ui_mode_t;

typedef enum {
    SP_BTN_APPROVE_SHORT = 1,
    SP_BTN_APPROVE_LONG,
    SP_BTN_REJECT_SHORT,
    SP_BTN_REJECT_LONG,
    SP_BTN_SETUP_LONG,
} sp_button_event_t;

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
