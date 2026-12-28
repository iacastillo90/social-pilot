#pragma once
/* Qué muestran los LEDs y la pantalla en cada estado, y cómo se leen los botones. Lógica pura. */
#include <stdbool.h>
#include <stdint.h>

#include "face.h"

#ifdef __cplusplus
extern "C" {
#endif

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

typedef struct {
    uint8_t r, g, b;
} sp_rgb_t;

/* Color de cada LED a los `t_ms` de encendido. `max` es el brillo de Kconfig (0-255) y `brightness` el que se pidió (0-100). */
void sp_leds_render(sp_rgb_t *out, int count, sp_ui_mode_t mode, uint32_t t_ms, int max, int brightness);
sp_face_t sp_face_for_mode(sp_ui_mode_t mode);

typedef enum {
    SP_BTN_NONE = 0,
    SP_BTN_APPROVE_SHORT,
    SP_BTN_APPROVE_LONG,
    SP_BTN_REJECT_SHORT,
    SP_BTN_REJECT_LONG,
    SP_BTN_SETUP_LONG,
} sp_button_event_t;

enum { SP_BTN_APPROVE = 0, SP_BTN_REJECT, SP_BTN_SETUP, SP_BTN_COUNT };

#define SP_BTN_TICK_MS 20
#define SP_BTN_LONG_MS 1500
#define SP_BTN_DEBOUNCE_MS 40

typedef struct {
    int held_ms;
    bool long_sent;
} sp_button_state_t;

/* Una lectura cada SP_BTN_TICK_MS. El apretón largo avisa sin esperar a que se suelte. */
sp_button_event_t sp_button_poll(sp_button_state_t *b, int button, bool pressed);

#ifdef __cplusplus
}
#endif
