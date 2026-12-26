#pragma once
/* Modos de los LEDs y eventos de los botones. Sin ESP-IDF: los usa la lógica pura (conv.c). */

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
