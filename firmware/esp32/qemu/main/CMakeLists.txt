set(fw ../../main)
# Con el gestor de componentes, idf_component.yml ya lo agrega; sin él (sin acceso al registro de
# Espressif) hay que tener el componente en EXTRA_COMPONENT_DIRS.
if("$ENV{IDF_COMPONENT_MANAGER}" STREQUAL "0")
    set(ws esp_websocket_client)
endif()
idf_component_register(
    SRCS "fakes.c"
         "${fw}/app_main.c" "${fw}/voice_client.c" "${fw}/config_store.c" "${fw}/proto.c" "${fw}/reminders.c"
         "${fw}/face.c" "${fw}/play_queue.c" "${fw}/app_logic.c" "${fw}/voice_rx.c" "${fw}/ui_model.c"
    INCLUDE_DIRS "${fw}"
    REQUIRES driver esp_eth esp_netif esp_event nvs_flash esp_app_format esp_timer json mbedtls esp_partition ${ws}
    EMBED_FILES "../../../../packages/voice-server/tests/fixtures/jfk.pcm"
    KCONFIG_PROJBUILD "${COMPONENT_DIR}/${fw}/Kconfig.projbuild"
)
