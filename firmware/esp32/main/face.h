#pragma once
/*
 * Cara en una pantalla monocroma de 128x64 (SSD1306): dos ojos y una boca que
 * cambian con el estado, parpadeo y una campana para los avisos. El búfer usa el
 * formato de páginas del SSD1306 (8 filas por byte, el bit 0 arriba), listo para
 * mandar. Lógica pura: sin ESP-IDF y sin fuente de letras.
 */
#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SP_FACE_W 128
#define SP_FACE_H 64
#define SP_FACE_BYTES (SP_FACE_W * SP_FACE_H / 8)

typedef enum {
    SP_FACE_SLEEP = 0, /* sin conexión: ojos cerrados */
    SP_FACE_IDLE,      /* esperando: ojos abiertos, sonrisa */
    SP_FACE_LISTENING, /* ojos grandes, boca abierta chica */
    SP_FACE_THINKING,  /* mira hacia arriba, puntos que avanzan */
    SP_FACE_SPEAKING,  /* la boca se abre y se cierra */
    SP_FACE_CONFIRM,   /* cejas levantadas: espera Aprobar o Rechazar */
    SP_FACE_PENDING,   /* una acción de la cola espera aprobación */
    SP_FACE_ERROR,     /* ojos en cruz */
    SP_FACE_SETUP,     /* portal de configuración: una llave */
    SP_FACE_REMINDER,  /* campana grande que se mueve */
} sp_face_t;

/* Dibuja la cara en `fb` (SP_FACE_BYTES). `t_ms` anima el parpadeo y la boca; `bell` agrega una campana chica. */
void sp_face_render(uint8_t *fb, sp_face_t face, uint32_t t_ms, bool bell);

/* Pixel encendido en (x, y); false fuera de la pantalla. */
bool sp_face_pixel(const uint8_t *fb, int x, int y);

#ifdef __cplusplus
}
#endif
