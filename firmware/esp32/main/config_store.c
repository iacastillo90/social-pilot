#include "config_store.h"

#include <string.h>

#include "nvs.h"
#include "proto.h"
#include "sdkconfig.h"

#define NS "sp_cfg"

static void get_str(nvs_handle_t h, const char *key, char *out, size_t cap)
{
    size_t len = cap;
    if (nvs_get_str(h, key, out, &len) != ESP_OK) out[0] = '\0';
}

esp_err_t sp_config_load(sp_config_t *cfg)
{
    memset(cfg, 0, sizeof *cfg);
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS, NVS_READONLY, &h);
    if (err == ESP_ERR_NVS_NOT_FOUND) return ESP_OK; /* todavía no se configuró */
    if (err != ESP_OK) return err;
    get_str(h, "ssid", cfg->ssid, sizeof cfg->ssid);
    get_str(h, "pass", cfg->pass, sizeof cfg->pass);
    get_str(h, "server", cfg->server, sizeof cfg->server);
    get_str(h, "token", cfg->token, sizeof cfg->token);
    get_str(h, "ota", cfg->ota_url, sizeof cfg->ota_url);
    nvs_close(h);
    return ESP_OK;
}

esp_err_t sp_config_save(const sp_config_t *cfg)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    if ((err = nvs_set_str(h, "ssid", cfg->ssid)) == ESP_OK && (err = nvs_set_str(h, "pass", cfg->pass)) == ESP_OK &&
        (err = nvs_set_str(h, "server", cfg->server)) == ESP_OK && (err = nvs_set_str(h, "token", cfg->token)) == ESP_OK &&
        (err = nvs_set_str(h, "ota", cfg->ota_url)) == ESP_OK) {
        err = nvs_commit(h);
    }
    nvs_close(h);
    return err;
}

esp_err_t sp_config_erase(void)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = nvs_erase_all(h);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    return err;
}

bool sp_config_complete(const sp_config_t *cfg)
{
    return cfg->ssid[0] && sp_valid_ws_url(cfg->server) && sp_valid_token(cfg->token);
}

#define NS_PREFS "sp_prefs"
#define NS_REM "sp_rem"

esp_err_t sp_prefs_load(int *volume, int *brightness)
{
    *volume = CONFIG_SP_VOLUME_DEFAULT;
    *brightness = 100;
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS_PREFS, NVS_READONLY, &h);
    if (err == ESP_ERR_NVS_NOT_FOUND) return ESP_OK;
    if (err != ESP_OK) return err;
    uint8_t v;
    if (nvs_get_u8(h, "volume", &v) == ESP_OK && v <= 100) *volume = v;
    if (nvs_get_u8(h, "bright", &v) == ESP_OK && v <= 100) *brightness = v;
    nvs_close(h);
    return ESP_OK;
}

esp_err_t sp_prefs_save(int volume, int brightness)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS_PREFS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    if ((err = nvs_set_u8(h, "volume", (uint8_t)volume)) == ESP_OK && (err = nvs_set_u8(h, "bright", (uint8_t)brightness)) == ESP_OK) {
        err = nvs_commit(h);
    }
    nvs_close(h);
    return err;
}

esp_err_t sp_reminders_load(sp_reminders_t *r)
{
    sp_rem_init(r);
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS_REM, NVS_READONLY, &h);
    if (err == ESP_ERR_NVS_NOT_FOUND) return ESP_OK;
    if (err != ESP_OK) return err;
    size_t len = sizeof *r;
    err = nvs_get_blob(h, "list", r, &len);
    nvs_close(h);
    /* Algo guardado por otra versión o roto: se empieza de cero (el servidor la vuelve a mandar). */
    if (err != ESP_OK || len != sizeof *r || !sp_rem_valid(r)) sp_rem_init(r);
    return ESP_OK;
}

esp_err_t sp_reminders_save(const sp_reminders_t *r)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS_REM, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = nvs_set_blob(h, "list", r, sizeof *r);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    return err;
}
