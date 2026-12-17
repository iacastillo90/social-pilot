# Firmware del asistente de voz (ESP32-S3)

Un dispositivo de escritorio que escucha, habla y aprueba con un botón, conectado al
servidor de voz de Social Pilot (`packages/voice-server`, protocolo v1).

- Palabra de activación local con ESP-SR: **"Hi ESP"** (ESP-SR no trae un modelo en español).
  El botón **Aprobar** también abre una conversación.
- Conversación fluida: el micrófono queda abierto y el servidor detecta cuándo termina cada
  frase; se puede interrumpir mientras el asistente habla (cancelación de eco local).
  Tras unos segundos sin que nadie hable, vuelve a esperar la palabra de activación.
- Audio PCM 16 bits: 16 kHz hacia el servidor y la frecuencia de Piper (22 050 Hz) hacia el parlante.
- Configuración por Wi-Fi desde el celular (portal), token propio por dispositivo y
  actualización por Wi-Fi (OTA) con vuelta atrás automática.
- LEDs y tres botones. La pantalla con cara queda para una próxima versión.

## Hardware

| Pieza | Pin del módulo | GPIO (por defecto) |
|---|---|---|
| ESP32-S3 N16R8 (16 MB flash, 8 MB PSRAM octal) | | |
| Micrófono INMP441 | SCK / WS / SD | 4 / 5 / 6 (L/R a GND, VDD a 3V3) |
| Amplificador MAX98357A + parlante 4–8 Ω | BCLK / LRC / DIN | 15 / 16 / 7 (VIN a 5 V) |
| LED WS2812 (el de la placa DevKitC-1) | DIN | 48 (en DevKitC-1 v1.1 es el 38) |
| Botón Aprobar | a GND | 1 |
| Botón Rechazar | a GND | 2 |
| Botón Configurar | a GND | 0 (el botón BOOT de la placa) |

Todos los pines se cambian en `idf.py menuconfig` → **Social Pilot: hardware**. Ahí también
están la ganancia del micrófono (`SP_MIC_SHIFT`), el brillo y los segundos de espera tras una respuesta.

## Compilar y grabar

Necesitás ESP-IDF 5.3 ([guía de instalación](https://docs.espressif.com/projects/esp-idf/en/v5.3.2/esp32s3/get-started/)).

```bash
cd firmware/esp32
idf.py set-target esp32s3
idf.py build flash monitor
```

La primera compilación descarga ESP-SR, el cliente WebSocket y el driver de LEDs. El CI
compila el firmware en cada PR y deja los binarios como artefacto (`firmware-esp32s3`).

Las pruebas de la lógica pura (mensajes del protocolo, conversión de audio, validaciones)
corren en la PC sin ESP-IDF:

```bash
make -C firmware/esp32/test/host
```

## Primer uso

1. En el dashboard, **Ajustes > Dispositivos > Agregar**. Copiá el token: se muestra una sola vez.
2. Encendé el equipo. Sin configuración, el LED respira en violeta y aparece la red
   `SocialPilot-XXXX` (abierta, salvo que configures `SP_PORTAL_PASSWORD`; ver [SEGURIDAD.md](SEGURIDAD.md)). Conectate desde el celular y abrí `http://192.168.4.1`.
3. Cargá el Wi-Fi, el servidor de voz (`ws://IP-DEL-SERVIDOR:8790`, o `wss://...` detrás de un proxy
   con TLS) y el token. La URL de actualización es opcional. Al guardar, el equipo reinicia.
4. Cuando el LED queda azul tenue, decí **"Hi ESP"** o apretá **Aprobar** y hablá.

Para volver al portal (otra red u otro token): mantené **Configurar** 1,5 segundos, o
mantenelo apretado al encender. Si borrás el dispositivo en el dashboard, el LED queda rojo fijo.

## LEDs y botones

| LED | Qué pasa |
|---|---|
| Violeta respirando | Portal de configuración abierto |
| Rojo respirando | Sin Wi-Fi o sin servidor (reintenta solo) |
| Rojo fijo | El servidor rechazó el token |
| Azul tenue | Esperando "Hi ESP" |
| Verde | Escuchando |
| Ámbar | Pensando |
| Azul respirando | Hablando |
| Magenta parpadeando | El asistente pide permiso para una acción |
| Ámbar parpadeando | Una acción de la cola espera aprobación |

- **Aprobar** (corto): abre una conversación, o aprueba lo que el asistente pidió en esta conversación.
- **Rechazar** (corto): rechaza ese pedido, o corta lo que esté diciendo.
- **Rechazar** (largo): cancela y cierra la conversación.
- **Aprobar / Rechazar** (largo, con el LED ámbar parpadeando y sin conversación abierta): aprueba
  o rechaza la acción de la cola (por ejemplo, una publicación). Antes de que puedas decidir, el
  equipo la dice en voz alta; la decisión queda en la auditoría con el nombre del dispositivo.
  Solo funciona con el token propio del dispositivo, no con el token compartido.
- **Configurar** (largo): borra la configuración y vuelve al portal.

## Actualización por Wi-Fi

Si cargás una URL de actualización (`https://.../manifest.json`), el equipo la revisa un minuto
después de encender y cada 12 horas:

```json
{ "version": "0.2.0", "url": "https://tu-servidor/social_pilot_voice.bin" }
```

Si la versión es mayor que la instalada (`PROJECT_VER` en `CMakeLists.txt`), la descarga, la
instala en la otra partición y reinicia. La versión nueva se confirma cuando se autentica con el
servidor; si se reinicia antes, vuelve sola a la anterior. Solo acepta `https`.

Para que solo acepte imágenes firmadas con tu clave, compilá con `sdkconfig.signed`; los pasos,
el portal con contraseña y el cifrado de flash y NVS están en [SEGURIDAD.md](SEGURIDAD.md).

## Qué falta probar en el hardware

Esto compila en CI, pero no se probó en un equipo real. Hay que verificar:

- **Pines y cableado** de la tabla de arriba con tu placa (sobre todo el GPIO del LED).
- **Nivel del micrófono**: si el servidor no entiende o satura, ajustá `SP_MIC_SHIFT` (más alto, más ganancia).
- **Palabra de activación**: que "Hi ESP" despierte a 1–2 metros y no se dispare sola.
- **Cancelación de eco**: que puedas interrumpir mientras habla sin que el asistente se escuche a sí mismo.
  Depende de la distancia entre micrófono y parlante y del volumen.
- **Reproducción**: que la voz de Piper suene sin cortes a 22 050 Hz.
- **Reconexión**: cortar el Wi-Fi o reiniciar el servidor y ver que vuelve solo.
- **Aprobación con el botón**: crear un borrador de publicación y aprobarlo manteniendo Aprobar.
- **OTA**: publicar un manifiesto con una versión mayor y ver que actualiza y confirma.
- **OTA firmada**: con `sdkconfig.signed`, que acepte una imagen firmada y rechace una sin firmar o con otra clave.
- **Portal con contraseña**: que el celular se conecte a la red del portal con `SP_PORTAL_PASSWORD`.
- **Cifrado de flash y NVS**: en modo development y en un equipo de repuesto, siguiendo SEGURIDAD.md.
- **Memoria**: que no haya reinicios por falta de RAM con conversaciones largas (`idf.py monitor`).

## Estructura

| Archivo | Qué hace |
|---|---|
| `main/app_main.c` | Arranque y máquina de estados de la conversación |
| `main/audio.c` | I2S, ESP-SR (eco, detección de voz y palabra de activación) y reproducción |
| `main/voice_client.c` | WebSocket con el protocolo v1 |
| `main/portal.c` | Portal de configuración (red abierta + formulario) |
| `main/net.c`, `main/config_store.c` | Wi-Fi y configuración en NVS |
| `main/ui.c` | LEDs y botones |
| `main/ota.c` | Actualización por Wi-Fi con vuelta atrás y firma opcional |
| `sdkconfig.signed`, `SEGURIDAD.md` | Actualizaciones firmadas y guía de cifrado |
| `main/proto.c` | Lógica pura (se prueba en la PC con `test/host`) |
