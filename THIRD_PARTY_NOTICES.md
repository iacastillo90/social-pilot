# Avisos de terceros

Avisos de copyright de lo que se usa o se distribuye en la fase 1 (voz). Copiados de la fuente el 24-12-2026. Origen,
commits y riesgos: `docs/REUTILIZACION.md`. No cubre todavía las dependencias de npm, Node, Debian ni ESP-IDF.

**La imagen `voice` lleva una copia de este archivo. Quien la distribuya debe sumar el texto de la GPL-3.0 y el
`ThirdPartyNotices.txt` de ONNX Runtime, que hoy no trae.**

## Imagen Docker `voice`

### Licencia MIT

| Componente | Dónde va | Aviso |
|---|---|---|
| whisper.cpp y ggml v1.9.6 | `whisper-cli`, `whisper-server` | Copyright (c) 2023-2026 The ggml authors |
| YaRN (`ggml-cpu/ops.cpp`) | ídem | Copyright (c) 2023 Jeffrey Quesnelle and Bowen Peng. |
| stb_vorbis 1.22 (se elige MIT) | ídem | Copyright (c) 2017 Sean Barrett |
| cpp-httplib 0.20.0 | solo `whisper-server` | Copyright (c) 2025 Yuji Hirose. All rights reserved. (cabecera incluida); Copyright (c) 2017 yhirose (`LICENSE` de v0.20.0) |
| nlohmann/json 3.11.2 | `whisper-server` y `piper` | Copyright (c) 2013-2022 Niels Lohmann |
| Partes dentro de nlohmann/json | ídem | 2008-2009 Björn Hoehrmann; 2009 Florian Loitsch; 2016-2021 Evan Nemerson; 2018 The Abseil Authors |
| Modelos Whisper (pesos) | `ggml-*.bin` | Copyright (c) 2022 OpenAI |
| Silero VAD 6.3 (pesos, y red portada en `silero.ts`) | `packages/voice-server` | Copyright (c) 2020-present Silero Team |
| Piper 2023.11.14-2 | `piper` | Copyright (c) 2022 Michael Hansen |
| piper-phonemize 1.2.0 | `libpiper_phonemize.so` | Copyright (c) 2023 Michael Hansen |
| spdlog 1.12.0 | `piper` | Copyright (c) 2016 Gabi Melman. |
| fmt (copia incluida en spdlog) | `piper` | Copyright (c) 2012 - present, Victor Zverovich |
| ONNX Runtime 1.14.1 | `libonnxruntime.so` | Copyright (c) Microsoft Corporation |
| libtashkeel | `libpiper_phonemize.so`, `libtashkeel_model.ort` | Copyright (c) 2023 Musharraf |

Texto común (comparado con el archivo de licencia de cada uno; solo cambian los saltos de línea. De YaRN solo se vio el
comentario en el código, y de las partes de nlohmann/json, sus cabeceras):

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

fmt agrega esta excepción:

```text
--- Optional exception to the license ---

As an exception, if, as a result of your compiling your source code, portions
of this Software are embedded into a machine-executable object form of such
source code, you may redistribute such embedded portions in such object form
without including the above copyright and permission notices.
```

- **miniaudio 0.11.24** (`whisper-cli`, `whisper-server`): dominio público o MIT-0, a elección. Copyright 2025 David Reid.
  No exige aviso.
- **ONNX Runtime** incluye a su vez terceros. Sus avisos están en
  <https://github.com/microsoft/onnxruntime/blob/v1.14.1/ThirdPartyNotices.txt> (5786 líneas): ese archivo debe ir en la
  imagen. El paquete de Piper no lo trae.

### espeak-ng (GPL-3.0 o posterior)

`libespeak-ng.so.1.52.0.1`, `espeak-ng` y `espeak-ng-data/`, dentro del paquete de Piper.

```text
Copyright (C) 2005 to 2013 by Jonathan Duddington
email: jonsd@users.sourceforge.net
Copyright (C) 2013-2017 Reece H. Dunn

This program is free software; you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation; either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program; if not, see: <http://www.gnu.org/licenses/>.
```

Aviso tomado de `src/libespeak-ng/speech.c`; otros archivos pueden nombrar a más autores. Texto completo de la licencia y
fuente: <https://github.com/rhasspy/espeak-ng/tree/0f65aa301e0d6bae5e172cc74197d32a6182200f> (commit deducido por la
fecha; ver `docs/REUTILIZACION.md`). El repositorio trae también `COPYING.APACHE`, `COPYING.BSD2` y `COPYING.UCD`.

### Voz `es_AR-daniela-high`

Entrenada por larcanio (<https://huggingface.co/larcanio/piper-voices>) con OpenSLR SLR61
(<https://www.openslr.org/61>), Copyright 2018, 2019 Google, Inc., licencia Creative Commons Attribution-ShareAlike 4.0
International (<https://creativecommons.org/licenses/by-sa/4.0/>). Ajustada a partir de la voz `en_US-lessac-high`, cuyos
datos tienen una licencia de investigación que excluye el uso comercial. Aviso propio del autor de la voz: sin verificar.

## Firmware ESP32

### Licencia Apache-2.0

El texto completo está en `LICENSE`, en la raíz de este repo. Ninguno trae archivo `NOTICE`.

| Componente | Aviso |
|---|---|
| esp_websocket_client 1.9.0 | SPDX-FileCopyrightText: 2015-2026 Espressif Systems (Shanghai) CO LTD |
| led_strip 2.5.5 | SPDX-FileCopyrightText: 2022-2024 Espressif Systems (Shanghai) CO LTD |
| esp-dsp (lo trae esp-sr) | Aviso por archivo: sin verificar |

### esp-sr 1.9.x

```text
ESPRESSIF MIT License

Copyright (c) 2018 <ESPRESSIF SYSTEMS (SHANGHAI) PTE LTD>

Permission is hereby granted for use on all ESPRESSIF SYSTEMS products, in which case,
it is free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Software, and to permit persons to whom the Software is furnished
to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Transcripción opcional con Parakeet (`STT_ENGINE=parakeet`)

No va en el repo ni, por defecto, en la imagen `voice`: el paquete entra solo si la imagen se construye con
`VOICE_PARAKEET=1`, y se usa solo si se elige ese motor.

- `sherpa-onnx-node` 2.0.4 (y su binario `sherpa-onnx-linux-x64` u otro según la plataforma), licencia Apache-2.0
  (campo `license` de ambos paquetes), de los autores de k2-fsa/sherpa-onnx (las cabeceras de su código dicen
  Copyright Xiaomi Corporation; no se revisó un archivo NOTICE). Dependencia **opcional** de
  `@social-pilot/voice-backend`; se carga con `import()` solo con `STT_ENGINE=parakeet`. El binario trae
  `libonnxruntime.so` (ONNX Runtime, MIT, Copyright (c) Microsoft Corporation), sin su `ThirdPartyNotices.txt`.
- **ONNX Runtime** 1.28.2 (`libonnxruntime.so` dentro de `sherpa-onnx-linux-x64`; la versión sale del propio
  binario), licencia MIT, Copyright (c) Microsoft Corporation. Licencia:
  <https://github.com/microsoft/onnxruntime/blob/v1.28.2/LICENSE>. Avisos de sus propias dependencias, que el paquete
  npm no incluye: <https://github.com/microsoft/onnxruntime/blob/v1.28.2/ThirdPartyNotices.txt>. Es dependencia
  indirecta de la imagen `voice` solo cuando se construye con `VOICE_PARAKEET=1`.
- Modelo **Parakeet TDT 0.6B v3** (`nvidia/parakeet-tdt-0.6b-v3`), de NVIDIA, licencia CC-BY-4.0
  (<https://creativecommons.org/licenses/by/4.0/>). Se usa la conversión a ONNX int8 de sherpa-onnx
  (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`). Atribución: «Parakeet TDT 0.6B v3, de NVIDIA, bajo CC-BY-4.0;
  convertido a ONNX por el proyecto sherpa-onnx». Quien distribuya el modelo debe mantener este crédito y el enlace a
  la licencia, e indicar si lo modificó.

## Lectura de páginas

@mozilla/readability 0.6.0, Apache-2.0, Copyright (c) 2010 Arc90 Inc y Mozilla. linkedom 0.18.15, ISC, Copyright (c)
2020 Andrea Giammarchi. htmlparser2 12.0.0, MIT, Copyright (c) 2010-2022 Felix Böhm. Se usan como dependencias de
`@social-pilot/core`.

## Reconocimiento de caras en el panel

`@vladmandic/face-api` 1.7.15 y sus modelos (detector, puntos de la cara y rasgos) van dentro del panel compilado.
Licencia MIT, Copyright (c) Vladimir Mandic; mismo texto común de arriba. Es una continuación de face-api.js, de donde
vienen los pesos, e incluye TensorFlow.js (Apache-2.0, Copyright Google LLC).

## Calendarios por CalDAV

tsdav 2.5.3, licencia MIT, Copyright (c) 2021 natelindev. Se usa como dependencia de `@social-pilot/adapters`; sus
dependencias `debug` y `xml-js` también son MIT. Radicale (GPL-3.0) se usa solo como contenedor aparte en las pruebas.

## Incluido solo para las pruebas en la PC

cJSON 1.7.18, licencia MIT, Copyright (c) 2009-2017 Dave Gamble and cJSON contributors. La licencia completa está junto al
código, en `firmware/esp32/test/host/third_party/cJSON/LICENSE`. ESP-IDF también lo incluye en el firmware.

## Código de este repo

`packages/voice-server/src/playback.ts` toma una idea, sin copiar código, de `xinnan-tech/xiaozhi-esp32-server` (MIT,
Copyright (c) 2025 xinnan-tech). Se cita por cortesía.

## Evaluado y no adoptado (no se distribuye)

- smart-turn (código): BSD-2-Clause, Copyright (c) 2024–2025, Daily.

## Herramientas de la CI

Trivy y `aquasecurity/trivy-action` (Apache-2.0, Copyright Aqua Security Software Ltd.) se usan solo en la CI para
revisar las imágenes y generar su SBOM. No se distribuyen ni entran en ninguna imagen.

## Voz Kokoro en español (opcional)

Kokoro v1.0 (hexgrad/Kokoro-82M), modelo y voces `ef_dora`, `em_alex` y `em_santa`, licencia Apache-2.0, Copyright
hexgrad. Se usa la conversión a ONNX que publica k2-fsa/sherpa-onnx en su release `tts-models`
(`kokoro-multi-lang-v1_0` y `kokoro-int8-multi-lang-v1_0`, cada una con su `LICENSE` Apache-2.0). El modelo no se
distribuye en este repo ni en la imagen: se indica con `TTS_MODEL_DIR`. Ese archivo también trae `espeak-ng-data`
(GPL-3.0): no se usa ni hace falta extraerlo, porque los fonemas del español salen de
`packages/voice-backend/src/tts/spanish-phonemes.ts`, que es código propio.

