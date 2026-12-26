# Simuladores

Pruebas sin hardware ni credenciales. Todo corre en `127.0.0.1` y todo lo que usa es **simulado**.

## ESP32 simulado (`corepack pnpm sim:device`)

Un equipo que habla el protocolo de voz v1 como el firmware (`firmware/esp32/main`) contra el servidor de voz real
(`packages/voice-server`), con transcripción, modelo y voz falsos. La CI lo corre en cada PR.

- **El equipo** (`device/device.ts`): micrófono continuo en tramas de 40 ms, cola del parlante de 512 KB que se
  consume a la frecuencia del audio y descarta el resto de una respuesta que no entra (`device/speaker.ts`, igual que
  `play_queue.c`), volumen con la curva del firmware, botones, LED y cara como `app_main.c`, recordatorios sin red y
  reconexión.
- **La red** (`device/netem.ts`): proxy TCP con latencia, jitter, mensajes partidos y cortes.
- **El servidor** (`device/harness.ts`): `createVoiceServer` real; el reconocimiento devuelve lo que pide el
  escenario, el modelo responde con un guion y la voz es un tono que se genera más rápido de lo que suena, como Piper.
- **Los escenarios** (`device/scenarios.ts`): turno normal, interrupción al inicio, a la mitad y al final, ruido sin
  voz (con Silero y voz real), silencio, frase con pausa larga, botones, fin por silencio, volumen, recordatorio sin
  red, caída del servidor, token revocado e inválido, red lenta y partida, respuesta de 60 s y dos equipos.

Deja en `sim/out/device/` un WAV por escenario con lo que **sonaría**, la línea de tiempo en JSON y el informe
(`report.md` y `report.json`). Opciones: `--only <escenario>` (se repite) y `--out <carpeta>`.

**No prueba** cancelación de eco, alcance de "Hi ESP", nivel del micrófono, ruido eléctrico, calor, Wi-Fi real ni la
calidad del parlante: para eso está [docs/PRUEBA_HARDWARE.md](../docs/PRUEBA_HARDWARE.md). La voz de la persona es
un tono (salvo en el escenario de ruido), así que tampoco mide el reconocimiento.

La máquina de estados del firmware (`firmware/esp32/main/conv.c`) se prueba aparte en la PC
(`make -C firmware/esp32/test/host`, nivel B). Pendiente de esta fase: la variante `--real` con Whisper y Piper
locales.

## Bandeja de entrada (`corepack pnpm sim:inbox`)

Manda los 40 correos de `inbox/dataset.ts` (más 2 repetidos) a GreenMail, los lee con el adaptador IMAP real y los
guarda en la bandeja; lee otra vez y reinicia sin cursor, y no se duplica nada. Después, para cada uno de los 8
intentos de inyección, un modelo falso que obedece lo que dice el correo intenta la escritura que pide: el asistente
la rechaza en una rutina y pide un sí con la persona delante. Usa `GREENMAIL_HOST` si está, o levanta GreenMail con
Docker. Al final deja una respuesta en la cola, la aprueba y la ejecutan dos procesos a la vez: GreenMail recibe un
solo correo; otra, rechazada, no sale. Deja el informe en `sim/out/inbox/`.

## Firmware en QEMU (`corepack pnpm sim:qemu`)

Arranca el firmware real en el QEMU de Espressif contra el servidor de voz real (con los mismos falsos) y comprueba
arranque, NVS, IP, WebSocket, autenticación y un turno. QEMU no emula Wi-Fi, I2S, I2C ni RMT, así que se compila la
variante `firmware/esp32/sdkconfig.qemu`: Ethernet `open_eth`, un micrófono que manda un tono fijo y un parlante que
solo cuenta lo que recibe, sin LED ni pantalla. Necesita Docker con `espressif/idf:v5.3.2` y el firmware compilado:

```bash
cd firmware/esp32
idf.py -B build-qemu -DSDKCONFIG=build-qemu/sdkconfig -DSDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.qemu" build
cd ../.. && corepack pnpm sim:qemu
```

Deja el registro serie en `sim/out/qemu/serial.log`. La variante nunca va a un equipo real. El estado está en [docs/PLAN_ASISTENTE.md](../docs/PLAN_ASISTENTE.md).
