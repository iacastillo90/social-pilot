# El firmware dentro de QEMU, sin placa: arranque, NVS, red, WebSocket y tareas de verdad; micrófono,
# parlante, luces y botones de mentira (main/fakes.c). Se corre con `corepack pnpm sim:qemu`.
cmake_minimum_required(VERSION 3.16)
set(PROJECT_VER "0.1.0-qemu")
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(social_pilot_qemu)
