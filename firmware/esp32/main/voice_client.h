#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "voice_rx.h"

/*
 * Cliente del protocolo de voz v1 sobre WebSocket. El audio que llega va directo
 * al parlante; el resto se avisa a la app con eventos (desde la tarea del socket).
 * Cómo se interpreta cada mensaje está en voice_rx.c.
 */
typedef void (*sp_vc_cb_t)(const sp_vc_event_t *event);
/* Lista nueva de recordatorios y la hora del servidor (segundos desde 1970). Se llama
 * desde la tarea del socket: copiar rápido y volver. */
typedef void (*sp_vc_reminders_cb_t)(const sp_reminder_t *items, int count, int64_t server_now);

void sp_vc_set_reminders_cb(sp_vc_reminders_cb_t cb);

esp_err_t sp_vc_start(const char *url, sp_vc_cb_t cb);
bool sp_vc_connected(void);
esp_err_t sp_vc_send_text(const char *json, int len);
/* Encola audio del micrófono y vuelve enseguida: lo manda otra tarea. Si la cola está llena, se pierde ese bloque. */
esp_err_t sp_vc_send_audio(const int16_t *pcm, size_t samples);
/* Conversación nueva: lo que quedó en la cola es de la anterior y no se manda. */
void sp_vc_mic_reset(void);
