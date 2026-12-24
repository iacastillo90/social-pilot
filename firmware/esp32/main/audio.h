#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"

/* Se llama desde la tarea de audio: no bloquear mucho. */
typedef void (*sp_wake_cb_t)(void);
/* Audio limpio (AEC) a 16 kHz PCM16 mono, listo para mandar al servidor. */
typedef void (*sp_frame_cb_t)(const int16_t *pcm, size_t samples);

/*
 * Micrófono INMP441 (I2S0, 16 kHz) → AFE de ESP-SR (cancelación de eco con la
 * referencia de lo que suena, detección de voz y palabra de activación) y
 * parlante MAX98357A (I2S1, a la frecuencia que pida el servidor).
 */
esp_err_t sp_audio_init(sp_wake_cb_t on_wake, sp_frame_cb_t on_frame);
/* Mientras esté activo, cada bloque de audio limpio va a `on_frame`. */
void sp_audio_set_streaming(bool on);

/* Empieza una respuesta del servidor; lo que se encole hasta el próximo corte va a esa frecuencia. */
void sp_audio_play_begin(int sample_rate);
/* Encola audio recibido. Nunca espera al parlante: si no entra, descarta el resto de la respuesta.
 * Después de un corte se ignora hasta el próximo `begin`. */
void sp_audio_play_write(const uint8_t *data, size_t len);
/* Corta ya lo que suena (la persona interrumpió). Lo que se encole después no se borra. */
void sp_audio_play_stop(void);
bool sp_audio_playing(void);
/* Última vez (esp_timer, µs) que el detector local oyó voz cerca. */
int64_t sp_audio_last_speech_us(void);
/* Volumen del parlante por software, de 0 (silencio) a 100. */
void sp_audio_set_volume(int level);
int sp_audio_volume(void);
/* Campana de un recordatorio que sonó sin conexión (no bloquea). */
void sp_audio_chime(void);
