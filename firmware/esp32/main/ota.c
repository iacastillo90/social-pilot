#include "ota.h"

#include <string.h>

#include "cJSON.h"
#include "esp_app_desc.h"
#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_https_ota.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "proto.h"
#include "sdkconfig.h"

static const char *TAG = "ota";

/* Con sdkconfig.signed, esp_https_ota rechaza una imagen que no esté firmada con la
 * misma clave que la app que corre (ESP_ERR_OTA_VALIDATE_FAILED). */
#if defined(CONFIG_SECURE_SIGNED_ON_UPDATE_NO_SECURE_BOOT) || defined(CONFIG_SECURE_BOOT)
#define SP_OTA_SIGNED 1
#else
#define SP_OTA_SIGNED 0
#endif

#define MANIFEST_MAX 1024
#define FIRST_CHECK_MS (60 * 1000)
#define CHECK_EVERY_MS (12 * 60 * 60 * 1000)

static char s_manifest_url[200];

static bool is_https(const char *url)
{
    return url && strncmp(url, "https://", 8) == 0 && url[8] != '\0';
}

static esp_err_t fetch_manifest(char *buf, size_t cap)
{
    const esp_http_client_config_t cfg = {
        .url = s_manifest_url,
        .crt_bundle_attach = esp_crt_bundle_attach,
        .timeout_ms = 10000,
    };
    esp_http_client_handle_t http = esp_http_client_init(&cfg);
    if (!http) return ESP_FAIL;
    esp_err_t err = esp_http_client_open(http, 0);
    if (err == ESP_OK) {
        esp_http_client_fetch_headers(http);
        const int status = esp_http_client_get_status_code(http);
        int total = 0;
        while (status == 200 && total < (int)cap - 1) {
            const int n = esp_http_client_read(http, buf + total, (int)cap - 1 - total);
            if (n <= 0) break;
            total += n;
        }
        buf[total] = '\0';
        if (status != 200) {
            ESP_LOGW(TAG, "El manifiesto respondió %d", status);
            err = ESP_FAIL;
        }
    }
    esp_http_client_cleanup(http);
    return err;
}

static void check_once(void)
{
    static char buf[MANIFEST_MAX];
    if (fetch_manifest(buf, sizeof buf) != ESP_OK) return;
    cJSON *m = cJSON_Parse(buf);
    if (!m) {
        ESP_LOGW(TAG, "Manifiesto inválido");
        return;
    }
    const cJSON *version = cJSON_GetObjectItemCaseSensitive(m, "version");
    const cJSON *url = cJSON_GetObjectItemCaseSensitive(m, "url");
    const char *current = esp_app_get_description()->version;
    if (!cJSON_IsString(version) || !cJSON_IsString(url) || !is_https(url->valuestring)) {
        ESP_LOGW(TAG, "El manifiesto necesita version y una url https");
    } else if (sp_version_compare(version->valuestring, current) <= 0) {
        ESP_LOGI(TAG, "Al día (%s)", current);
    } else {
        ESP_LOGI(TAG, "Actualizando de %s a %s", current, version->valuestring);
        const esp_http_client_config_t http = {
            .url = url->valuestring,
            .crt_bundle_attach = esp_crt_bundle_attach,
            .timeout_ms = 30000,
            .keep_alive_enable = true,
        };
        const esp_https_ota_config_t ota = {.http_config = &http};
        const esp_err_t err = esp_https_ota(&ota);
        if (err == ESP_OK) {
            ESP_LOGI(TAG, "Actualización instalada; reinicio");
            cJSON_Delete(m);
            vTaskDelay(pdMS_TO_TICKS(500));
            esp_restart();
        }
        if (err == ESP_ERR_OTA_VALIDATE_FAILED && SP_OTA_SIGNED) {
            ESP_LOGE(TAG, "La imagen no está firmada con la clave de este equipo: no se instala");
        } else {
            ESP_LOGE(TAG, "Falló la actualización: %s", esp_err_to_name(err));
        }
    }
    cJSON_Delete(m);
}

static void ota_task(void *arg)
{
    (void)arg;
    vTaskDelay(pdMS_TO_TICKS(FIRST_CHECK_MS));
    for (;;) {
        check_once();
        vTaskDelay(pdMS_TO_TICKS(CHECK_EVERY_MS));
    }
}

esp_err_t sp_ota_start(const char *manifest_url)
{
    if (!manifest_url || !manifest_url[0]) return ESP_OK; /* sin OTA configurada */
    if (!is_https(manifest_url)) return ESP_ERR_INVALID_ARG;
    strlcpy(s_manifest_url, manifest_url, sizeof s_manifest_url);
    if (!SP_OTA_SIGNED) {
        ESP_LOGW(TAG, "OTA sin firma: compilá con sdkconfig.signed para aceptar solo imágenes firmadas");
    }
    return xTaskCreate(ota_task, "ota", 8 * 1024, NULL, 3, NULL) == pdPASS ? ESP_OK : ESP_ERR_NO_MEM;
}

void sp_ota_mark_valid(void)
{
    const esp_partition_t *running = esp_ota_get_running_partition();
    esp_ota_img_states_t state;
    if (esp_ota_get_state_partition(running, &state) == ESP_OK && state == ESP_OTA_IMG_PENDING_VERIFY) {
        if (esp_ota_mark_app_valid_cancel_rollback() == ESP_OK) ESP_LOGI(TAG, "Versión nueva confirmada");
    }
}
