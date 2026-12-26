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
- LEDs, tres botones y, opcional, una pantalla OLED con una cara que cambia según lo que pasa.
- El asistente puede subir o bajar el volumen y el brillo cuando se lo pedís por voz.
- Recordatorios aunque se caiga la red: el equipo guarda los de las próximas 48 horas y suena a la hora.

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
| Pantalla OLED SSD1306 128×64 I2C (opcional) | SDA / SCL | 8 / 9 (dirección 0x3C, VCC a 3V3) |

Todos los pines se cambian en `idf.py menuconfig` → **Social Pilot: hardware**. Ahí también
están la ganancia del micrófono (`SP_MIC_SHIFT`), el brillo, el volumen inicial (`SP_VOLUME_DEFAULT`)
y los segundos de espera tras una respuesta.

La pantalla viene apagada en la configuración por defecto. Para usarla, compilá con
`sdkconfig.display` (o activá `SP_DISPLAY_SSD1306` en menuconfig):

```bash
idf.py -B build-pantalla -DSDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.display" build
```

Si la pantalla no responde en la dirección configurada, el equipo sigue andando solo con los LEDs.

## Compilar y grabar

Necesitás ESP-IDF 5.3 ([guía de instalación](https://docs.espressif.com/projects/esp-idf/en/v5.3.2/esp32s3/get-started/)).

```bash
cd firmware/esp32
idf.py set-target esp32s3
idf.py build flash monitor
```

La primera compilación descarga ESP-SR, el cliente WebSocket y el driver de LEDs. El CI
compila el firmware en cada PR y deja los binarios como artefacto (`firmware-esp32s3`).

Las versiones de los componentes están fijas en `main/idf_component.yml`. Para subir una, cambia el número,
borra `managed_components/` y `dependencies.lock`, compila y repite las pruebas en la placa. `dependencies.lock`
no está en el repo: lo genera `idf.py reconfigure` con acceso al registro de Espressif.

Las pruebas de la lógica pura (mensajes del protocolo, conversión de audio, cola del parlante, validaciones)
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
| Amarillo pulsando | Suena un recordatorio |

- **Aprobar** (corto): abre una conversación, o aprueba lo que el asistente pidió en esta conversación.
- **Rechazar** (corto): rechaza ese pedido, o corta lo que esté diciendo.
- **Rechazar** (largo): cancela y cierra la conversación.
- **Aprobar / Rechazar** (largo, con el LED ámbar parpadeando y sin conversación abierta): aprueba
  o rechaza la acción de la cola (por ejemplo, una publicación). Antes de que puedas decidir, el
  equipo la dice en voz alta y hay que oírla completa: si no, la repite. Aprobar una publicación o una
  acción de un conector también la ejecuta, y el equipo dice cómo terminó. La decisión queda en la
  auditoría con el nombre del dispositivo.
  Solo funciona con el token propio del dispositivo, no con el token compartido.
- **Configurar** (largo): borra la configuración y vuelve al portal.
- **Aprobar** o **Rechazar** (corto, mientras suena un recordatorio): lo apaga, sin abrir una conversación.

## Pantalla

Con la OLED conectada, el equipo muestra una cara: dormida esperando la palabra de activación,
atenta al escuchar, pensativa, hablando con la boca en movimiento, con duda cuando pide permiso,
triste sin conexión y con una campanita cuando suena un recordatorio. Parpadea cada pocos segundos.
El brillo de la pantalla sigue al de los LEDs.

## Volumen y brillo por voz

Al conectarse, el equipo le dice al servidor qué sabe hacer, y el asistente recibe tres
herramientas solo durante esa conversación: cambiar el volumen, cambiar el brillo y leer el estado
del equipo (volumen, brillo, señal Wi-Fi y tiempo encendido). Decí, por ejemplo, "bajá el volumen a
la mitad". Los valores van de 0 a 100 y se guardan en el equipo, así que siguen igual al reiniciar.
Estas herramientas no publican nada ni tocan datos: solo cambian el equipo que está hablando.

## Recordatorios sin conexión

El servidor le manda al equipo los recordatorios de las próximas 48 horas (hasta 16, ya expandidos si
se repiten) y lo actualiza cada 30 segundos si cambian. El equipo los guarda en NVS y toma la hora del
servidor. Si se corta el Wi-Fi o el servidor, igual suenan a su hora: un tono de dos notas, el LED
amarillo y la campanita en la pantalla. Si el equipo estaba apagado y se prende con un recordatorio
atrasado hasta 30 minutos, también lo avisa.

Al volver la conexión, el equipo informa cuáles sonaron. El servidor los marca como entregados para
no repetirlos en otro canal y el asistente dice en voz alta cuáles fueron. Sin hora válida (un equipo
recién encendido sin red), no suena nada hasta que se conecte una vez.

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

## Simulación

Sin placa, hay dos formas de verlo andar (detalle en [sim/README.md](../../sim/README.md)):

- `corepack pnpm sim:device`: un equipo simulado en TypeScript con las mismas reglas que `main/conv.c`.
- `corepack pnpm sim:qemu`: este firmware en el QEMU de Espressif, compilado con `sdkconfig.qemu` (Ethernet
  virtual, audio falso, sin LED ni pantalla). Nunca grabes esa variante en un equipo real.

Ninguna reemplaza la prueba en la placa: [docs/PRUEBA_HARDWARE.md](../../docs/PRUEBA_HARDWARE.md).

## Qué falta probar en el hardware

Esto compila en CI, pero no se probó en un equipo real. Hay que verificar:

- **Conversación larga por `wss://`**, hablando encima: el envío y la recepción usan candados separados
  (`CONFIG_ESP_WS_CLIENT_SEPARATE_TX_LOCK`) sobre la misma sesión TLS. Si se corta o falla, apagalo.
- **Pines y cableado** de la tabla de arriba con tu placa (sobre todo el GPIO del LED).
- **Nivel del micrófono**: si el servidor no entiende o satura, ajustá `SP_MIC_SHIFT` (más alto, más ganancia).
- **Palabra de activación**: que "Hi ESP" despierte a 1–2 metros y no se dispare sola.
- **Cancelación de eco**: que puedas interrumpir mientras habla sin que el asistente se escuche a sí mismo.
  Depende de la distancia entre micrófono y parlante y del volumen.
- **Reproducción**: que la voz de Piper suene sin cortes a 22 050 Hz. Si se corta con un Wi-Fi flojo, sube
  `VOICE_PLAYBACK_LEAD_MS` en el servidor (400 por defecto).
- **Interrupción**: pide una respuesta de unos 20 segundos y habla encima al principio, a la mitad y en la última
  palabra. Tiene que callarse enseguida (menos de medio segundo), entender lo que dijiste y no repetir un resto
  de la respuesta vieja al empezar la nueva.
- **Micrófono mientras habla**: en `idf.py monitor` no tiene que aparecer "Cola del parlante llena" ni errores de
  envío del cliente WebSocket durante una respuesta larga.
- **Cambio de frecuencia**: que la campana (16 kHz) y la voz (22 050 Hz) seguidas no suenen aceleradas ni con un clic fuerte.
- **Reconexión**: cortar el Wi-Fi o reiniciar el servidor y ver que vuelve solo. Con el token rechazado reintenta
  una vez por minuto.
- **Aprobación con el botón**: crear un borrador de publicación, aprobarlo manteniendo Aprobar y oír el resultado.
  Repetirlo apretando antes de que termine la frase: tiene que volver a decirla sin aprobar.
- **OTA**: publicar un manifiesto con una versión mayor y ver que actualiza y confirma.
- **OTA firmada**: con `sdkconfig.signed`, que acepte una imagen firmada y rechace una sin firmar o con otra clave.
- **Portal con contraseña**: que el celular se conecte a la red del portal con `SP_PORTAL_PASSWORD`.
- **Cifrado de flash y NVS**: en modo development y en un equipo de repuesto, siguiendo SEGURIDAD.md.
- **Memoria**: que no haya reinicios por falta de RAM con conversaciones largas (`idf.py monitor`).
- **Pantalla**: compilada con `sdkconfig.display`, que la cara se vea bien, parpadee y cambie con cada estado.
- **Volumen y brillo por voz**: pedirlos y ver que cambian y que siguen igual después de reiniciar.
- **Recordatorio sin red**: crear uno para dentro de 2 minutos, cortar el Wi-Fi, oír el tono y,
  al reconectar, que el asistente lo mencione una sola vez.
- **Tono**: que se oiga bien con el volumen bajo y alto.

## Estructura

| Archivo | Qué hace |
|---|---|
| `main/app_main.c` | Arranque, recordatorios y órdenes del servidor |
| `main/conv.c` | Máquina de estados de la conversación: botones, mensajes y LEDs (lógica pura) |
| `main/audio.c` | I2S, ESP-SR (eco, detección de voz y palabra de activación) y reproducción |
| `main/play_queue.c` | Cola del parlante: nunca espera y separa el audio nuevo del cortado (lógica pura) |
| `main/voice_client.c` | WebSocket con el protocolo v1 |
| `main/portal.c` | Portal de configuración (red abierta + formulario) |
| `main/net.c`, `main/config_store.c` | Wi-Fi y configuración en NVS |
| `main/ui.c` | LEDs, botones y refresco de la pantalla |
| `main/face.c`, `main/display.c` | Dibujo de la cara (lógica pura) y driver de la OLED |
| `main/reminders.c` | Lista de recordatorios sin conexión (lógica pura) |
| `main/audio_qemu.c`, `main/ui_qemu.c`, `sdkconfig.qemu` | Variante para QEMU (solo simulación) |
| `main/ota.c` | Actualización por Wi-Fi con vuelta atrás y firma opcional |
| `sdkconfig.signed`, `SEGURIDAD.md` | Actualizaciones firmadas y guía de cifrado |
| `main/proto.c` | Lógica pura (se prueba en la PC con `test/host`, junto con `conv.c`, `face.c`, `reminders.c` y `play_queue.c`) |
