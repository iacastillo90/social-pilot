#pragma once
#include "esp_err.h"

/*
 * Actualización por Wi-Fi. Si hay una URL de manifiesto (https), la revisa un
 * minuto después de encender y cada 12 horas. El manifiesto es JSON:
 *   {"version": "0.2.0", "url": "https://.../social_pilot_voice.bin"}
 * Si la versión es mayor, descarga, instala en la otra partición y reinicia.
 * La imagen nueva queda a prueba: si no llega a autenticarse con el servidor
 * y el equipo se reinicia, vuelve sola a la versión anterior.
 */
esp_err_t sp_ota_start(const char *manifest_url);
/* La versión actual funciona: cancela la vuelta atrás. */
void sp_ota_mark_valid(void);
