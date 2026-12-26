# Prueba con la placa

Lo que hay que comprobar cuando tengas el ESP32-S3 armado. La lógica del firmware ya se prueba en la PC
(`corepack pnpm sim:device`) y el firmware compilado, en QEMU (`corepack pnpm sim:qemu`). Aquí queda lo que
ninguna simulación puede decir. Reserva unas dos horas, sigue el orden y anota lo que salga distinto.

## Antes de empezar

- [ ] Placa ESP32-S3 **N16R8**, micrófono INMP441, amplificador MAX98357A con parlante de 4 a 8 Ω y tres botones a GND.
  El cableado está en [firmware/esp32/README.md](../firmware/esp32/README.md).
- [ ] El servidor de voz corriendo en la misma red y el dashboard abierto.
- [ ] Un cable USB de datos y ESP-IDF 5.3.2. Deja `idf.py monitor` abierto durante toda la prueba.
- [ ] Un cronómetro (sirve el del celular) y una cinta métrica.
- [ ] Un equipo nuevo en **Ajustes > Dispositivos**, con su token a mano.

Alimenta el amplificador con 5 V de una fuente de al menos 1 A. Con el USB de una laptop puede reiniciarse al sonar fuerte.

## 1. Encendido y configuración

| Paso | Valor esperado | Si falla |
|---|---|---|
| Graba con `idf.py build flash monitor` | Arranca sin reinicios. El LED respira en violeta | `PSRAM ... not found`: la placa no es N16R8. LED apagado: cambia `SP_LED_GPIO` (38 en la DevKitC-1 v1.1) |
| Conéctate a `SocialPilot-XXXX`, abre `http://192.168.4.1`, carga Wi-Fi, servidor y token | Reinicia y en menos de 30 s el LED queda azul tenue | Rojo respirando: Wi-Fi o dirección del servidor. Rojo fijo: el token. Solo usa Wi-Fi de 2,4 GHz |
| Mira **Ajustes > Dispositivos** | Aparece la última conexión y la versión | Entró con el token compartido: carga el propio |
| Desenchufa y vuelve a enchufar | Vuelve solo, sin pedir la configuración | Revisa en el monitor si hay errores de NVS |

## 2. Micrófono

| Paso | Valor esperado | Si falla |
|---|---|---|
| Aprieta **Aprobar** y di "hola, ¿qué hora es?" a 50 cm | El LED pasa a verde y el texto sale completo en la línea `Oí:` del monitor | Texto vacío: revisa L/R a GND y los pines 4, 5 y 6 |
| Repite a 1 m y a 2 m, cinco veces cada uno | Se entienden al menos 4 de 5 a 1 m, y 3 de 5 a 2 m | Bajo: baja `SP_MIC_SHIFT` de a 1 (menos es más fuerte). Saturado o entrecortado: súbelo |
| Aprieta **Aprobar** y quédate en silencio con un ventilador o la tele de fondo | No responde a nada y a los 8 s vuelve a azul tenue | Abre turnos solo: aleja el micrófono del ruido o sube `SP_MIC_SHIFT` |

## 3. "Hi ESP"

| Paso | Valor esperado | Si falla |
|---|---|---|
| Dilo 10 veces a 1 m y 10 a 2 m | Despierta 9 de 10 a 1 m, y 7 de 10 a 2 m | Corrige antes el nivel del micrófono. El modelo está en inglés: prueba "jai i-es-pi" |
| Déjalo una hora con música o la tele | Como mucho una activación falsa | Aléjalo del parlante de la tele. Si sigue, usa solo el botón |

## 4. Parlante

| Paso | Valor esperado | Si falla |
|---|---|---|
| Pide una respuesta larga ("explícame qué es la fotosíntesis") | Voz continua, sin cortes ni chasquidos | Cortes: sube `VOICE_PLAYBACK_LEAD_MS` en el servidor de 400 a 700. Zumbido: separa los cables del I2S de los de 5 V y une las GND |
| "Pon el volumen al 100", "al 50", "al 10" | Cambia cada vez y no distorsiona al 100 | Distorsiona al máximo: revisa la fuente y usa un volumen menor. Reinicios al sonar: fuente débil |
| Toca el amplificador y la placa tras 10 min hablando | Tibios, se pueden tocar | Muy calientes: parlante de menos de 4 Ω o cableado en corto. Desenchufa |

## 5. Interrumpir (cancelación de eco)

La simulación manda el micrófono limpio. Esta es la parte que más puede cambiar en la placa.

| Paso | Valor esperado | Si falla |
|---|---|---|
| Pide una respuesta larga y **no hables** | Termina entera. En el monitor no aparece un `Oí:` con sus propias palabras | Se oye a sí mismo: baja el volumen, separa el micrófono del parlante al menos 10 cm y no los pongas de frente |
| Habla encima al principio, a la mitad y en la última palabra | Calla en menos de medio segundo, entiende lo que dijiste y no repite un resto de lo viejo | No calla: habla más fuerte o baja el volumen; si solo falla con volumen alto, es el eco |
| Repite con el volumen al 30, 60 y 90 | Funciona al menos hasta 60 | Anota hasta qué volumen funciona: es el máximo recomendable para tu armado |

Mientras tanto, en el monitor no tiene que aparecer `Cola del parlante llena` ni `La red no alcanza`.

## 6. Botones y aprobaciones

Usa una cuenta de prueba: aprobar **publica de verdad** si la red está conectada.

| Paso | Valor esperado | Si falla |
|---|---|---|
| Crea un borrador y espera a que el equipo lo diga entero; mantén **Aprobar** 1,5 s | LED ámbar parpadeando, después dice que se publicó. Una sola publicación | No la dice: el equipo usa el token compartido, no el propio |
| Repite apretando antes de que termine la frase | No publica y la dice de nuevo desde el principio | Es un error: no lo uses para aprobar y avisa |
| Crea otro y mantén **Rechazar** | No publica y queda rechazado en el panel | Revisa el GPIO 2 |
| Aprieta cada botón 20 veces rápido | Sin acciones dobles | Rebote: revisa los cables o suma 100 nF entre el botón y GND |

## 7. Red

| Paso | Valor esperado | Si falla |
|---|---|---|
| Apaga el router 2 minutos y préndelo | En unos segundos el LED respira en rojo; vuelve solo en menos de 1 minuto desde que hay Wi-Fi | Queda en rojo: mira en el monitor el motivo que da el Wi-Fi |
| Crea un recordatorio para dentro de 2 minutos y apaga el router | Suena la campana a la hora (como mucho 25 s tarde si el corte fue justo antes). Al volver, lo cuenta una sola vez | No suena: el equipo tiene que haberse conectado una vez desde que se encendió, para tener la hora |
| Reinicia el servidor mientras habla | Calla, LED rojo respirando, y vuelve solo | — |
| Usa el equipo en el cuarto más lejano | Sin cortes. "¿Cómo está el equipo?" dice la señal: mejor que -70 dBm | Peor que -75 dBm: acerca el router o sube `VOICE_PLAYBACK_LEAD_MS` |
| Borra el equipo en **Ajustes > Dispositivos** | En 10 s o menos el LED queda rojo fijo | — |
| Si vas a usarlo desde afuera, repite las secciones 4 y 5 por `wss://` | Igual que en la red local | Se corta al hablar encima: apaga `CONFIG_ESP_WS_CLIENT_SEPARATE_TX_LOCK` y vuelve a probar |

## 8. Resistencia

| Paso | Valor esperado | Si falla |
|---|---|---|
| Déjalo encendido 24 horas y conversa cada tanto | Sin reinicios. "¿Cómo está el equipo?" da el tiempo encendido | Copia del monitor las líneas desde `Guru Meditation` o `rst:` |
| 10 minutos de conversación seguida | Sin reinicios ni respuestas cada vez más lentas | Copia el monitor y avisa |

## 9. Actualización y seguridad (opcional)

Con un equipo de repuesto y siguiendo [SEGURIDAD.md](../firmware/esp32/SEGURIDAD.md): actualización por Wi-Fi a una versión
mayor, que rechace una imagen sin firmar y que el portal pida contraseña. **El cifrado de flash no se puede deshacer:**
pruébalo al final y solo en modo development.

## Qué cubre cada prueba

| | En la PC (`sim:device`) | En QEMU (`sim:qemu`) | En la placa |
|---|---|---|---|
| Decisiones del equipo: conversación, aprobaciones, recordatorios, reconexión | sí, el mismo código C | un turno | falta |
| FreeRTOS, NVS, cliente WebSocket, memoria externa | no, imitados | sí, emulados | falta |
| Wi-Fi, I2S, LED, pantalla, botones, portal, OTA | no | no | falta |
| ESP-SR: "Hi ESP" y cancelación de eco | no | no | falta |
| Micrófono, parlante, ruido eléctrico y calor | no | no | falta |
