set(srcs "app_main.c" "proto.c" "config_store.c" "portal.c" "net.c" "play_queue.c" "conv.c" "voice_client.c" "ota.c"
         "reminders.c" "face.c")
if(CONFIG_SP_QEMU)
    # Emulador: sin I2S, ESP-SR, LEDs ni pantalla (ver sdkconfig.qemu).
    list(APPEND srcs "audio_qemu.c" "ui_qemu.c")
else()
    list(APPEND srcs "audio.c" "ui.c" "display.c")
endif()

idf_component_register(
    SRCS ${srcs}
    INCLUDE_DIRS "."
    REQUIRES driver esp_lcd esp_wifi esp_eth esp_netif esp_event nvs_flash esp_http_server esp_http_client esp_https_ota
             app_update esp_app_format esp_timer json mbedtls esp_partition
)
