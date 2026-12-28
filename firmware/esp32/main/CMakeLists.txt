idf_component_register(
    SRCS "app_main.c" "proto.c" "config_store.c" "portal.c" "net.c" "audio.c" "play_queue.c" "voice_client.c" "ui.c" "ota.c"
         "reminders.c" "face.c" "app_logic.c" "voice_rx.c" "ui_model.c" "display.c"
    INCLUDE_DIRS "."
    REQUIRES driver esp_lcd esp_wifi esp_netif esp_event nvs_flash esp_http_server esp_http_client esp_https_ota
             app_update esp_app_format esp_timer json mbedtls esp_partition
)
