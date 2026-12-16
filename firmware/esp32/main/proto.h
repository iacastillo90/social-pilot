#pragma once
/*
 * Lógica pura del firmware: mensajes del protocolo de voz v1, conversión de
 * audio y validaciones. No depende de ESP-IDF, así que se prueba en la PC
 * (test/host) además de compilarse para el ESP32-S3.
 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SP_PROTOCOL_VERSION 1
#define SP_MIC_SAMPLE_RATE 16000

/* Escapa texto para meterlo entre comillas en JSON. Devuelve los bytes escritos
 * (sin el NUL) o -1 si no entra en `cap`. */
int sp_json_escape(const char *in, char *out, size_t cap);

/* Arman los mensajes JSON del cliente. Devuelven la longitud o -1 si no entra. */
int sp_build_auth(char *out, size_t cap, const char *token, const char *device_id, const char *firmware);
int sp_build_audio_start(char *out, size_t cap, int sample_rate, bool vad);
int sp_build_simple(char *out, size_t cap, const char *type);
int sp_build_confirm(char *out, size_t cap, bool approve);
/* Aprueba o rechaza la acción de la cola que avisó el servidor (`pending`). */
int sp_build_decide_pending(char *out, size_t cap, const char *id, bool approve, const char *payload_hash);

/* Estados que manda el servidor (`state`). */
typedef enum {
    SP_STATE_UNKNOWN = 0,
    SP_STATE_IDLE,
    SP_STATE_LISTENING,
    SP_STATE_THINKING,
    SP_STATE_SPEAKING,
} sp_state_t;

sp_state_t sp_parse_state(const char *name);

/* INMP441 entrega muestras de 24 bits alineadas a la izquierda en 32 bits.
 * Pasa a PCM16 con una ganancia en bits (shift) y saturación. */
void sp_pcm32_to_pcm16(const int32_t *in, int16_t *out, size_t samples, int shift);

/* Remuestreo lineal de PCM16 mono (para la referencia del cancelador de eco).
 * Devuelve cuántas muestras escribió en `out` (como mucho `out_cap`). `pos` guarda
 * la fase entre llamadas (empezar en 0). */
size_t sp_resample_linear(const int16_t *in, size_t in_len, int in_rate, int16_t *out, size_t out_cap, int out_rate, double *pos);

/* Intercala micrófono y referencia como espera el AFE ("MR"). `ref` puede ser NULL (silencio). */
void sp_interleave_mr(const int16_t *mic, const int16_t *ref, int16_t *out, size_t samples);

/* URL del servidor de voz aceptable: ws:// o wss:// con host. */
bool sp_valid_ws_url(const char *url);

/* Token aceptable para guardar: imprimible, sin espacios, 8 a 200 caracteres. */
bool sp_valid_token(const char *token);

/* Compara versiones "1.2.3" (ignora un prefijo "v" y sufijos tras '-'). <0, 0 o >0. */
int sp_version_compare(const char *a, const char *b);

/* Decodifica un valor de formulario x-www-form-urlencoded en el lugar. */
void sp_url_decode(char *s);

/* Busca `key` en un cuerpo x-www-form-urlencoded y copia su valor decodificado.
 * Devuelve false si no está o no entra. */
bool sp_form_value(const char *body, const char *key, char *out, size_t cap);

#ifdef __cplusplus
}
#endif
