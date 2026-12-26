# Palabra de activación propia: informe de viabilidad

Fecha: 26-12-2026. Solo un informe, como pide el plan: no se entrenó ni se integró nada.

## Qué se comprobó

Leí la portada de `OHF-Voice/micro-wake-word` (copia de la página del 4-10-2026; no pude ver la fecha del último
commit ni releases). Lo que dice:

- Licencia Apache-2.0: se puede usar en este repo.
- Entrena modelos para TensorFlow Lite para microcontroladores. Audio de 16 kHz mono, 40 características de
  espectrograma cada 10 ms con el preprocesador de `micro_speech` (supresión de ruido y ganancia automática), y un
  modelo en streaming que infiere cada 30 ms (convoluciones MixConv, código adaptado de `kws_streaming` de Google).
- Las muestras positivas se generan con el generador de muestras de Piper; las negativas son conjuntos ya
  procesados en Hugging Face.
- El propio proyecto dice que es una versión temprana, que entrenar un buen modelo es muy difícil y que el cuaderno
  de ejemplo da un modelo que casi seguro no sirve tal cual. No publica tasas de falsos positivos.
- Los modelos ya entrenados están en `esphome/micro-wake-word-models`.

## Lo que no pude comprobar

- No pude bajar nada de Hugging Face desde este entorno (bloqueado): ni las muestras negativas ni las voces de Piper
  para generar positivas. Por eso no hay ninguna medición.
- No verifiqué cuánta RAM y CPU usa un modelo en el ESP32-S3 de este proyecto ni cómo convive con el audio por
  WebSocket que ya corre en el equipo.
- La integración de referencia es la de ESPHome. **Hay que revisar su licencia antes de copiar nada**: este firmware
  es ESP-IDF propio y no usa ESPHome.

## Opciones

1. **`esp-sr` WakeNet (Espressif):** modelos ya entrenados que corren en el ESP32-S3; su licencia solo permite usarlo
   en chips de Espressif, que es este caso. Lo más rápido para tener "una" palabra de activación, pero no "Pilot":
   las palabras propias se encargan a Espressif.
2. **microWakeWord con una palabra propia ("Pilot"):** Apache-2.0 y entrenable, pero el entrenamiento es el trabajo
   difícil: miles de muestras sintéticas con varias voces, horas de negativos, GPU, y pruebas en la sala real para
   medir falsos positivos por hora. Habría que portar el preprocesador de `micro_speech` y TFLite Micro (Apache-2.0)
   al firmware.
3. **Seguir con el botón** (lo de hoy): sin falsos positivos, sin micrófono abierto todo el tiempo.

## Recomendación

No bloquear nada por esto. Mantener el botón como forma principal. Si se quiere manos libres: primero probar un
modelo ya entrenado (WakeNet o uno de `micro-wake-word-models`) en la placa para medir RAM, CPU y falsos positivos
en la casa; recién con esos números decidir si vale entrenar "Pilot" con microWakeWord. En cualquier caso: el LED
tiene que mostrar cuándo el micrófono escucha, y nada del audio previo a la palabra sale del equipo.
