#pragma once
#include <stdbool.h>

#include "config_store.h"
#include "esp_err.h"

/* Inicia netif y el loop de eventos (una vez). */
esp_err_t sp_net_init(void);
/* Conecta a la red guardada y espera hasta `timeout_ms`. Reintenta solo si se cae. */
esp_err_t sp_net_connect(const sp_config_t *cfg, int timeout_ms);
bool sp_net_connected(void);
/* Señal del Wi-Fi en dBm; 0 si no se sabe. */
int sp_net_rssi(void);
/* Identificador estable a partir de la MAC: "sp-a1b2c3". */
void sp_net_device_id(char *out, size_t cap);
