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
/* `auth` con lo que sabe hacer el equipo (`caps`) y los recordatorios que sonaron sin
 * conexión (`fired`, ids tal como los mandó el servidor). Las listas pueden estar vacías. */
int sp_build_auth_ex(char *out, size_t cap, const char *token, const char *device_id, const char *firmware,
                     const char *const *caps, size_t ncaps, const char *const *fired, size_t nfired);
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

/* Órdenes del servidor para las herramientas del equipo (`device_command`). */
typedef enum {
    SP_CMD_UNKNOWN = 0,
    SP_CMD_SET_VOLUME,
    SP_CMD_SET_BRIGHTNESS,
    SP_CMD_STATUS,
} sp_device_cmd_t;

sp_device_cmd_t sp_parse_device_cmd(const char *name);

/* Un nivel de 0 a 100 a partir de lo que mandó el servidor (redondea y recorta). */
int sp_clamp_level(double value);

/* Respuesta a una orden: `result_json` es un objeto JSON que armó el firmware. */
int sp_build_device_ok(char *out, size_t cap, const char *id, const char *result_json);
int sp_build_device_error(char *out, size_t cap, const char *id, const char *error);

typedef struct {
    int volume;      /* 0-100 */
    int brightness;  /* 0-100 */
    bool display;
    const char *firmware;
    int rssi;        /* dBm; 0 si no se sabe */
    long uptime_s;
    int reminders;   /* recordatorios guardados para avisar sin conexión */
} sp_device_status_t;

/* Objeto JSON con el estado del equipo (para `device_status`). */
int sp_build_status_json(char *out, size_t cap, const sp_device_status_t *status);

/* Volumen por software: ganancia Q15 con curva cuadrática (el oído es logarítmico),
 * 0 = silencio y 100 = sin cambio. */
int32_t sp_volume_gain_q15(int volume);
void sp_pcm16_apply_gain(int16_t *pcm, size_t samples, int32_t gain_q15);

/* Campana de dos notas para un recordatorio sin conexión. Escribe hasta `cap` muestras
 * PCM16 mono a `rate` y devuelve cuántas. */
size_t sp_chime_render(int16_t *out, size_t cap, int rate);

/* Copia texto UTF-8 sin cortar un carácter a la mitad. Devuelve los bytes copiados. */
size_t sp_utf8_copy(char *out, size_t cap, const char *in);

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
