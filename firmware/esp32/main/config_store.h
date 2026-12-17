#pragma once
#include <stdbool.h>

#include "esp_err.h"
#include "reminders.h"

/* Configuración que carga la persona desde el portal y vive en NVS. */
typedef struct {
    char ssid[33];
    char pass[65];
    char server[200];  /* ws://host:8790 o wss://host/voice */
    char token[201];   /* token del dispositivo (Ajustes > Dispositivos) */
    char ota_url[200]; /* opcional: https://.../manifest.json */
} sp_config_t;

esp_err_t sp_config_load(sp_config_t *cfg);
esp_err_t sp_config_save(const sp_config_t *cfg);
esp_err_t sp_config_erase(void);
/* Tiene lo mínimo para conectarse (red, servidor y token válidos). */
bool sp_config_complete(const sp_config_t *cfg);

/* Volumen y brillo que eligió la persona (o el asistente). Sobreviven a un reinicio
 * y a volver al portal. Si no hay nada guardado, quedan los valores de Kconfig. */
esp_err_t sp_prefs_load(int *volume, int *brightness);
esp_err_t sp_prefs_save(int volume, int brightness);

/* Recordatorios para avisar sin conexión y los que ya sonaron sin informar. */
esp_err_t sp_reminders_load(sp_reminders_t *r);
esp_err_t sp_reminders_save(const sp_reminders_t *r);
