#pragma once
#include "esp_err.h"

/*
 * Configuración inicial: el equipo crea la red abierta "SocialPilot-XXXX" y
 * sirve un formulario en http://192.168.4.1 para cargar el Wi-Fi, el servidor
 * de voz y el token. Al guardar, reinicia. No vuelve nunca (salvo que se
 * mantenga el botón de configuración al encender).
 */
esp_err_t sp_portal_run(void);
