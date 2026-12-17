#include "portal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "config_store.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "proto.h"
#include "sdkconfig.h"

static const char *TAG = "portal";

static const char PAGE_HEAD[] =
    "<!doctype html><html lang=es><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
    "<title>Social Pilot</title><style>body{font:16px system-ui;max-width:28em;margin:2em auto;padding:0 1em}"
    "label{display:block;margin:1em 0 .3em;font-weight:600}input{width:100%;padding:.6em;box-sizing:border-box}"
    "button{margin-top:1.5em;padding:.8em 1.2em;font-size:1em}small{color:#666}</style>";

static const char PAGE_FORM[] =
    "<h1>Configurar el asistente</h1>"
    "<form method=post action=/save>"
    "<label for=ssid>Red Wi-Fi</label><input id=ssid name=ssid maxlength=32 required>"
    "<label for=pass>Contraseña del Wi-Fi</label><input id=pass name=pass type=password maxlength=64>"
    "<label for=server>Servidor de voz</label><input id=server name=server placeholder='ws://192.168.1.10:8790' maxlength=199 required>"
    "<small>La IP de la máquina donde corre Social Pilot, puerto 8790 (o wss://tu-dominio/voice).</small>"
    "<label for=token>Token del dispositivo</label><input id=token name=token maxlength=200 required>"
    "<small>Se crea en el dashboard: Ajustes &gt; Dispositivos.</small>"
    "<label for=ota>Actualizaciones (opcional)</label><input id=ota name=ota placeholder='https://.../manifest.json' maxlength=199>"
    "<button>Guardar y reiniciar</button></form>";

static esp_err_t send_page(httpd_req_t *req, const char *body)
{
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    httpd_resp_sendstr_chunk(req, PAGE_HEAD);
    httpd_resp_sendstr_chunk(req, body);
    return httpd_resp_sendstr_chunk(req, NULL);
}

static esp_err_t on_root(httpd_req_t *req)
{
    return send_page(req, PAGE_FORM);
}

static void restart_task(void *arg)
{
    (void)arg;
    vTaskDelay(pdMS_TO_TICKS(1500));
    esp_restart();
}

static esp_err_t on_save(httpd_req_t *req)
{
    if (req->content_len <= 0 || req->content_len > 1500) return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Formulario inválido");
    char *body = calloc(1, req->content_len + 1);
    if (!body) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "Sin memoria");
    int got = 0;
    while (got < (int)req->content_len) {
        int r = httpd_req_recv(req, body + got, req->content_len - got);
        if (r <= 0) {
            free(body);
            return ESP_FAIL;
        }
        got += r;
    }

    sp_config_t cfg = {0};
    bool ok = sp_form_value(body, "ssid", cfg.ssid, sizeof cfg.ssid) && cfg.ssid[0] &&
              sp_form_value(body, "server", cfg.server, sizeof cfg.server) && sp_form_value(body, "token", cfg.token, sizeof cfg.token);
    if (!sp_form_value(body, "pass", cfg.pass, sizeof cfg.pass)) cfg.pass[0] = '\0';
    if (!sp_form_value(body, "ota", cfg.ota_url, sizeof cfg.ota_url)) cfg.ota_url[0] = '\0';
    free(body);

    const char *problem = NULL;
    if (!ok) problem = "Faltan datos.";
    else if (!sp_valid_ws_url(cfg.server)) problem = "El servidor tiene que empezar con ws:// o wss://.";
    else if (!sp_valid_token(cfg.token)) problem = "El token no es válido: copialo de nuevo desde el dashboard.";
    else if (cfg.ota_url[0] && strncmp(cfg.ota_url, "https://", 8) != 0) problem = "Las actualizaciones solo se bajan por https://.";
    if (problem) {
        char page[512];
        snprintf(page, sizeof page, "<h1>No se guardó</h1><p>%s</p><p><a href=/>Volver</a></p>", problem);
        return send_page(req, page);
    }

    esp_err_t err = sp_config_save(&cfg);
    memset(&cfg, 0, sizeof cfg);
    if (err != ESP_OK) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "No se pudo guardar");
    send_page(req, "<h1>Listo</h1><p>El asistente se reinicia y se conecta a tu Wi-Fi. Ya podés cerrar esta página.</p>");
    xTaskCreate(restart_task, "restart", 2048, NULL, 5, NULL);
    return ESP_OK;
}

esp_err_t sp_portal_run(void)
{
    esp_netif_create_default_wifi_ap();
    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_WIFI_SOFTAP);
    wifi_config_t ap = {0};
    int n = snprintf((char *)ap.ap.ssid, sizeof ap.ap.ssid, "SocialPilot-%02X%02X", mac[4], mac[5]);
    ap.ap.ssid_len = (uint8_t)n;
    ap.ap.channel = 6;
    ap.ap.max_connection = 2;
    /* Con contraseña, el token y la clave del Wi-Fi no viajan por una red abierta. */
    const char *portal_pass = CONFIG_SP_PORTAL_PASSWORD;
    if (strlen(portal_pass) >= 8) {
        strlcpy((char *)ap.ap.password, portal_pass, sizeof ap.ap.password);
        ap.ap.authmode = WIFI_AUTH_WPA2_PSK;
    } else {
        if (portal_pass[0]) ESP_LOGW(TAG, "SP_PORTAL_PASSWORD tiene menos de 8 caracteres: la red queda abierta");
        ap.ap.authmode = WIFI_AUTH_OPEN;
    }
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_AP));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &ap));
    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_LOGI(TAG, "Portal de configuración en la red %s, http://192.168.4.1", (char *)ap.ap.ssid);

    httpd_handle_t server = NULL;
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.max_open_sockets = 3;
    ESP_ERROR_CHECK(httpd_start(&server, &config));
    const httpd_uri_t root = {.uri = "/", .method = HTTP_GET, .handler = on_root};
    const httpd_uri_t save = {.uri = "/save", .method = HTTP_POST, .handler = on_save};
    httpd_register_uri_handler(server, &root);
    httpd_register_uri_handler(server, &save);
    return ESP_OK;
}
