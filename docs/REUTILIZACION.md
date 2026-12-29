# Reutilización de código abierto

Piezas de terceros que se usan o se evalúan en la fase 1 (voz). Comprobado el 24-12-2026 en el commit o versión indicados.
Los avisos de copyright están en `THIRD_PARTY_NOTICES.md`. Señala riesgos; no es asesoría legal.

Estados: **en uso** (nuevo en la fase 1), **ya se usaba**, **en evaluación** (sin adoptar).

## Riesgos que piden una decisión

1. **La voz predeterminada puede no permitir uso comercial.** El `MODEL_CARD` de `es_AR-daniela-high` dice que se ajustó a
   partir de la voz `lessac`. La [licencia de los datos de lessac](https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html)
   limita el uso a investigación y excluye "any commercial purpose, including the development, marketing,
   commercialisation, sale or licencing of voice synthesis". Si eso alcanza a un modelo derivado no está resuelto; en la
   [discusión de Piper](https://github.com/rhasspy/piper/discussions/271) un usuario opina que sí y el autor de Piper dice
   que no lo sabe. Además, los datos argentinos son CC BY-SA 4.0: exigen atribución y, si el modelo cuenta como obra
   adaptada, compartirlo con la misma licencia.
2. **La imagen Docker `voice` contiene GPL-3.0.** El paquete oficial de Piper trae `espeak-ng`, y `piper` está enlazado con
   `libespeak-ng.so.1` (comprobado con `readelf`). Nuestro código lo ejecuta como proceso aparte, sin enlazarlo, lo que
   en principio mantiene Apache-2.0 para el repo. Pero **quien publique o entregue la imagen distribuye espeak-ng**: debe
   incluir el texto de la GPL y dar acceso al código fuente correspondiente. El paquete no trae ningún archivo de licencia.
   Construirla para uso propio, sin entregarla, no es distribuirla. La CI hoy la construye con `push: false`.
3. **La imagen no incluye todos los avisos de terceros.** MIT los exige también en binarios. El `Dockerfile` ya copia
   `THIRD_PARTY_NOTICES.md`; faltan la GPL-3.0 y el `ThirdPartyNotices.txt` de ONNX Runtime.
4. **esp-sr no es MIT normal ni código abierto en sentido estricto.** Solo permite el uso en productos Espressif. Sirve
   para el ESP32-S3; no se puede llevar esa parte a otro chip.

## Piezas

### xiaozhi-esp32-server: ritmo de envío (en uso)

- **Fuente:** <https://github.com/xinnan-tech/xiaozhi-esp32-server>, commit `2e74b7c726fafd77e430232c0497557f04a4e373`,
  `main/xiaozhi-server/core/utils/audioRateController.py`.
- **Licencia:** MIT (`LICENSE` de ese commit).
- **Qué se tomó:** solo la idea: posición de reproducción virtual y reajuste del reloj tras una pausa.
- **Qué cambió:** reescrita en TypeScript en `packages/voice-server/src/playback.ts`, con reloj inyectable, adelanto
  configurable y corte por interrupción.
- **Alternativa descartada:** usar el servidor Python completo; duplicaría el asistente y sumaría otro lenguaje.

### whisper.cpp (`whisper-cli` ya se usaba; `whisper-server`, en uso)

- **Fuente:** <https://github.com/ggml-org/whisper.cpp>, v1.9.6, commit `96ec4d9823e9d0211944172da35f9f29134af990`,
  `examples/cli` y `examples/server`.
- **Licencia:** MIT (`LICENSE`).
- **Qué se tomó:** los binarios, sin modificar, como procesos separados. En la línea base el `Dockerfile` compila con
  `WHISPER_BUILD_SERVER=OFF`; `whisper-server` lo integra la tarea 1.3.
- **Alternativa descartada:** seguir solo con `whisper-cli`, que carga el modelo en cada transcripción.

| Incluido al compilar | Versión | Licencia (vista en) | Entra en |
|---|---|---|---|
| ggml | la del repo | MIT (`LICENSE`) | ambos |
| miniaudio | 0.11.24 | dominio público o MIT-0 (final de `examples/miniaudio.h`) | ambos |
| stb_vorbis | 1.22 | MIT o dominio público (final de `examples/stb_vorbis.c`) | ambos |
| YaRN | — | MIT (comentario en `ggml-cpu/ops.cpp`) | ambos |
| cpp-httplib | 0.20.0 | MIT (cabecera de `examples/server/httplib.h`) | servidor |
| nlohmann/json | 3.11.2 | MIT (cabeceras SPDX de `examples/json.hpp`) | servidor |

No entran con las opciones actuales: `llamafile/sgemm.cpp` (`GGML_LLAMAFILE` apagado) y KleidiAI (apagado). En ARM con SVE
entraría además una función tomada de OpenVINO (`ggml-cpu/vec.h`); la imagen actual es x86-64.

### Modelos Whisper en formato ggml (`base` ya se usaba y sigue siendo el predeterminado; `small` y `large-v3-turbo-q5_0`, opcionales)

- **Fuente:** pesos de <https://github.com/openai/whisper>, convertidos y publicados en
  `huggingface.co/ggerganov/whisper.cpp`. SHA-1 en `models/README.md` de whisper.cpp v1.9.6:
  - `base`: `465707469ff3a37a2b9b8d8f89f2f99de7299dac` (coincide con el `Dockerfile`)
  - `small`: `55356645c2b361a969dfd0ef2c5a50d530afd8d5`
  - `large-v3-turbo-q5_0`: `e050f7970618a659205450ad97eb95a18d69c9ee`
- **Licencia:** MIT. El `README.md` de OpenAI (commit `86098128c0b4f24f0e2aa2994de830614b474227`) dice: "Whisper's code and
  model weights are released under the MIT License". La ficha del repo convertido en Hugging Face: sin verificar.
- **Qué se tomó y qué cambió:** los archivos ya convertidos (y cuantizados, en `q5_0`), sin cambios nuestros.
- **Alternativa descartada:** `small` como predeterminado: baja algo los errores, pero tarda unas 3 veces más y usa 2,5
  veces la memoria (mediciones en `docs/PLAN_ASISTENTE.md`). `large-v3-turbo-q5_0` no se midió.

### Piper (ya se usaba)

- **Fuente:** <https://github.com/rhasspy/piper>, versión 2023.11.14-2, commit `38917ffd8c0e219c6581d73e07b30ef1d572fce1`,
  `piper_linux_x86_64.tar.gz` (SHA-256 igual al del `Dockerfile`).
- **Licencia:** MIT (`LICENSE.md`) para Piper; el paquete completo incluye GPL-3.0.
- **Qué se tomó:** el binario, sin modificar, como proceso separado.
- **Alternativa descartada:** `OHF-Voice/piper1-gpl`, su sucesor, por ser GPL. Kokoro (Apache-2.0) queda como opción si
  se decide quitar espeak-ng o cambiar la voz; no se evaluó en esta fase.

| Dentro del paquete | Licencia (vista en) |
|---|---|
| espeak-ng, bifurcación de rhasspy (1.52.0.1) | GPL-3.0 o posterior (`COPYING`, `README.md`) |
| piper-phonemize 1.2.0 | MIT (`LICENSE.md`) |
| ONNX Runtime 1.14.1 | MIT (`LICENSE` de v1.14.1), con terceros propios |
| spdlog 1.12.0 y fmt | MIT (`LICENSE` de cada uno; fmt en 9.1.0) |
| nlohmann/json 3.11.2 | MIT (`LICENSE.MIT`) |
| libtashkeel (código y modelo de árabe) | MIT (`LICENSE` del repo; el modelo por separado: sin verificar) |

Piper se compiló con la rama `master` de espeak-ng, sin fijar commit. Por la fecha sería
`0f65aa301e0d6bae5e172cc74197d32a6182200f`; es una deducción. Quien distribuya la imagen debería guardar esa fuente.

### Voces de Piper

Licencias según el `MODEL_CARD` de la copia de sherpa-onnx (k2-fsa). La imagen y las mediciones usan los archivos de
`rhasspy/piper-voices`, commit `614fc090ceb399b07c52e6c9e4c8cc6523a44b9f`; los de daniela coinciden con el SHA-256 del
`Dockerfile`.

| Voz | Estado | Datos | Base del entrenamiento |
|---|---|---|---|
| `es_AR-daniela-high` | ya se usaba, va en la imagen | [OpenSLR 61](https://www.openslr.org/61), CC BY-SA 4.0 | lessac (high) |
| `es_ES-davefx-medium` | mirada, sin usar: no funciona con este Piper | CC0 | lessac (medium) |
| `es_MX-claude-high` | solo para generar frases de medición | Apache-2.0 | sin verificar (remite a Hugging Face) |

Solo daniela se distribuye. Alternativas miradas para reemplazar a daniela: `es_ES-sharvard-medium` (CC BY 3.0) y
`es_MX-ald-medium` (Unlicense) también vienen de lessac, la segunda a través de davefx. `es_ES-carlfm-x_low` (dominio
público, entrenada desde cero) evita el problema, con calidad muy baja y acento de España.

### Componentes del firmware (ya se usaban)

| Pieza | Fuente y versión | Licencia (vista en) | Alternativa descartada |
|---|---|---|---|
| esp_websocket_client | [esp-protocols](https://github.com/espressif/esp-protocols), `components/esp_websocket_client`, fijada en 1.9.0 (`60a3549a5d84ca3832131fe1386b46623ed5f7db`) | Apache-2.0 (`LICENSE` y SPDX) | escribir un cliente propio |
| esp-sr | [esp-sr](https://github.com/espressif/esp-sr) fijada en 1.9.5 (`e99761ab195a1dc7e0477150e7eb2f908862b7c4`) | "ESPRESSIF MIT License", solo productos Espressif (`LICENSE`) | micro-wake-word (Apache-2.0): obligaría a cambiar la detección que ya funciona |
| esp-dsp | dependencia de esp-sr, `<=1.5.0`; al compilar se resolvió 1.4.12 | Apache-2.0 (`LICENSE` de `master`; la versión que se resuelva: sin verificar) | — |
| led_strip | [idf-extra-components](https://github.com/espressif/idf-extra-components) fijada en 2.5.5 (la licencia se revisó en 2.5.6, `9a664de4ccdc5971b20e648d0174e2afa31cad30`) | Apache-2.0 (`LICENSE` y SPDX) | — |

Se usan sin modificar. Las versiones directas son exactas en `idf_component.yml`; no hay `dependencies.lock`, así que
las indirectas (esp-dsp) dependen del día en que se compile.
La licencia de esp-sr no menciona aparte los modelos de WakeNet; el firmware usa "Hi, ESP" (`WN9_HIESP`).

### cJSON 1.7.18 (solo pruebas en la PC)

- **Fuente:** <https://github.com/DaveGamble/cJSON>, commit `acc76239bee01d8e9c858ae2cab296704e52d916`, el que trae ESP-IDF
  5.3.2 (copiado de la imagen `espressif/idf:v5.3.2`).
- **Licencia:** MIT (`LICENSE`, incluida en `firmware/esp32/test/host/third_party/cJSON`).
- **Qué se tomó:** `cJSON.c` y `cJSON.h`, sin cambios, para que la prueba en la PC use el mismo analizador que el equipo.
- **Alternativa descartada:** un analizador propio para las pruebas: probaría otra cosa.

### QEMU de Espressif 9.2.2 (solo pruebas)

- **Fuente:** <https://github.com/espressif/qemu>, versión `esp-develop-9.2.2-20250817`, binario oficial x86_64 con SHA-256
  fijo en `sim/device/qemu.ts`.
- **Licencia:** GPL-2.0. Se descarga al correr `sim:qemu` y se ejecuta como proceso aparte: no se distribuye ni se enlaza.
- **Alternativa descartada:** el QEMU 9.0.0 que trae la imagen de ESP-IDF 5.3.2: no emula la memoria externa del S3 y el
  firmware no arranca. La red por `open_eth` sigue el ejemplo `protocol_examples_common` de ESP-IDF (Unlicense o CC0-1.0).

### Silero VAD (en uso)

- **Fuente:** <https://github.com/snakers4/silero-vad>, v6.3, commit `63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01` (paquete de
  PyPI 6.3).
- **Licencia:** MIT (`LICENSE`), código y pesos.
- **Qué se tomó:** los pesos `silero_vad_16k.safetensors` sin cambios (SHA-256
  `64cf7fecff23d5f1c4053940a94290b21959efae78b32b6e535f69758591797d`), en `packages/voice-server/models`, y la estructura de la
  red de `src/silero_vad/tinygrad_model.py`.
- **Qué cambió:** la red está portada a TypeScript en `packages/voice-server/src/silero.ts`, sin dependencias. En 75 trozos de
  voz real difiere del modelo ONNX oficial en menos de 0,00001.
- **Alternativa descartada:** `onnxruntime-node` (MIT): unos 300 MB con binarios nativos para un modelo de 1,2 MB.
- **Para la prueba:** 2,4 s de `samples/jfk.wav` de whisper.cpp (discurso inaugural de John F. Kennedy, 1961, dominio público
  por ser obra del gobierno de EE. UU.).

### Smart Turn v3 (evaluado, no adoptado)

| Pieza | Versión | Código | Pesos |
|---|---|---|---|
| [smart-turn](https://github.com/pipecat-ai/smart-turn) v3 | `4e12f2bbef04e47c348836f57100885f6973a5ae` | BSD-2-Clause (`LICENSE`) | en Hugging Face: **licencia sin verificar**. El `README.md` del código llama al modelo "truly open model (BSD 2-clause license)" |

Se midió con los pesos v3.2 que trae el paquete `pipecat-ai` 1.19.0 de PyPI (BSD-2-Clause). No redujo los cortes en las
pausas y a veces tarda 2 s en cerrar la frase (mediciones en `docs/PLAN_ASISTENTE.md`). No hay nada suyo en el repo.

## Sin verificar

- Las fichas en huggingface.co de `piper-voices`, de `larcanio`, de los modelos ggml y de smart-turn v3.
- Commit exacto de espeak-ng y de piper-phonemize dentro del binario de Piper.
- La licencia de lessac y la página de OpenSLR se leyeron con una herramienta que resume páginas, no en el original
  completo. Conviene abrirlas antes de decidir.

## Fase 4: bandeja de entrada (26-12-2026)

Dependencias nuevas de `packages/adapters`, con la licencia del registro de npm y versiones fijas de al menos tres
días (ninguna dependencia nueva de otra persona trae código copiado a este repo):

| Paquete | Versión | Licencia | Para qué | Descartado |
|---|---|---|---|---|
| `imapflow` | 2.15.2 | MIT | Leer el correo por IMAP, casilla en solo lectura | — |
| `nodemailer` | 11.1.0 | MIT-0 | Mandar por SMTP | — |
| `postal-mime` | 4.3.0 | MIT-0, sin dependencias | Pasar el correo crudo a texto y adjuntos | `mailparser` 3.15.9: trae `html-to-text` → `domutils` con seis avisos de seguridad (dos altos) sobre HTML muy anidado, justo lo que puede mandar un desconocido; las versiones que lo sacan tenían menos de un día |
| GreenMail (imagen `greenmail/standalone:2.1.8`) | 2.1.8 | Apache-2.0 | Servidor de correo simulado, solo como servicio en la CI y en `sim:inbox` | — |

El paso de HTML a texto del correo es propio (`emailHtmlToText` en `packages/core/src/inbox`): no interpreta el HTML
y deja a la vista el texto que el HTML escondía.

## Fase 6: calendarios propios por CalDAV (26-12-2026)

Licencias revisadas en el registro de npm el 26-12-2026.

| Paquete | Versión | Licencia | Para qué | Descartado |
|---|---|---|---|---|
| `tsdav` | 2.5.3 (publicada el 22-12-2026) | MIT; dependencias `debug` y `xml-js`, MIT | Leer los calendarios de la persona por CalDAV (iCloud, Nextcloud, Fastmail, Google por CalDAV, Radicale), con las repeticiones expandidas por el servidor | `ical.js` (MPL-2.0) para leer el iCalendar: alcanza con un lector propio de VEVENT porque el servidor ya expande las repeticiones |
| Radicale (imagen `tomsquest/docker-radicale:3.5.4.0`) | 3.5.4 | GPL-3.0 | Servidor CalDAV simulado, **solo como servicio aparte** en la CI y en las pruebas; no se copia código | — |

El lector de eventos (`parseIcsEvents` en `packages/adapters/src/calendar`) es propio.

## Fase 6: voz desde un servidor aparte (26-12-2026)

`packages/voice-backend/src/tts/speech-server.ts` es propio: habla con la API `/v1/audio/speech` (PCM en streaming).
El servidor de síntesis va **aparte**, por ejemplo [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI)
(Apache-2.0) con el modelo Kokoro-82M (Apache-2.0 según su ficha en Hugging Face). Las voces tienen licencia propia y
no se revisaron: no se pudo bajar nada de Hugging Face desde este entorno. No se copia código de ninguno.

## Fase 6: lectura de páginas con Readability (26-12-2026)

| Paquete | Versión | Licencia | Para qué | Descartado |
|---|---|---|---|---|
| `@mozilla/readability` | 0.6.0 | Apache-2.0 | `web_read` deja el artículo y saca menús, avisos y pies | — |
| `linkedom` | 0.18.15 | ISC | DOM liviano para Readability, sin ejecutar nada de la página | `jsdom` (MIT): mucho más pesado |
| `htmlparser2` | 12.0.0 (forzado con `overrides` en `pnpm-workspace.yaml`) | MIT | `linkedom` pide la 10, que trae `domutils` 3 con avisos altos (GHSA-67qx-9g9r-35qr y otros); la 12 usa `domutils` 4.1.2 sin avisos | — |

Si Readability no encuentra un artículo claro (menos de 200 caracteres), sigue el corte propio de antes.

## Revisión de imágenes en la CI (fase 7)

| Herramienta | Versión | Licencia | Para qué | Descartado |
|---|---|---|---|---|
| Trivy (`aquasecurity/trivy`, binario que instala la acción) | v0.70.0 | Apache-2.0 | Revisar las imágenes `backend`, `web` y `voice` en la CI (frena solo con CRÍTICOS que tienen arreglo) y generar su SBOM CycloneDX | Grype (Apache-2.0): equivalente, pero Trivy ya genera el SBOM en el mismo paso |
| `aquasecurity/trivy-action` | v0.36.0, fijada por commit `ed142fd` | Apache-2.0 | Correr Trivy en GitHub Actions con caché de su base de datos | — |

Solo se usan en la CI: no se copia código ni entran en ninguna imagen.

## Fase 7: más evaluaciones por escenario (26-12-2026)

Las expectativas nuevas de `scripts/eval-lib.ts` toman ideas, no código, de
[promptfoo](https://github.com/promptfoo/promptfoo) (MIT): aserciones negadas sobre la respuesta (`reply_excludes`,
como su `not-icontains`), chequeos deterministas antes que un juez LLM (largo, formato, cantidad de preguntas) y un
resumen del informe por tipo de caso. La forma de los escenarios sigue siendo la de `qa/scenarios` de OpenClaw (MIT).
No se agrega dependencia y no se copió código; la licencia de promptfoo no se volvió a revisar hoy.

## Fase 7: transcripción opcional con Parakeet (26-12-2026)

| Pieza | Versión | Licencia | Para qué | Cómo entra |
|---|---|---|---|---|
| `sherpa-onnx-node` (k2-fsa/sherpa-onnx) | 2.0.4 | Apache-2.0 | Reconocedor offline NeMo transducer en el mismo proceso de Node | Dependencia opcional de `@social-pilot/voice-backend`, cargada con `import()` solo con `STT_ENGINE=parakeet` |
| Parakeet TDT 0.6B v3 (NVIDIA), ONNX int8 de sherpa-onnx | `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` | CC-BY-4.0 (pesos; pide crédito a NVIDIA, nombre del modelo y enlace a la licencia) | Transcripción multilingüe, con español | Fuera del repo y de la imagen; se indica con `STT_MODEL_DIR` |

- **Fuente del modelo:** release `asr-models` de <https://github.com/k2-fsa/sherpa-onnx> (Hugging Face estaba bloqueado
  en este entorno). Original: `nvidia/parakeet-tdt-0.6b-v3`.
- **Código:** `packages/voice-backend/src/stt/sherpa-parakeet.ts` es propio; usa la API pública de `sherpa-onnx-node`
  (`OfflineRecognizer.createAsync`, `createStream`, `decodeAsync`). No se copia código.
- **Whisper sigue por defecto.** Parakeet se elige con `STT_ENGINE=parakeet`; la imagen `voice` no trae el modelo.
- **Solo para medir:** `scripts/bench-stt.ts --engines sherpa-whisper` usa Whisper base en sherpa-onnx (release
  `asr-models`, MIT por OpenAI) para comparar en el mismo motor. El proyecto sigue usando whisper.cpp.
- **Riesgo:** el binario de `sherpa-onnx-linux-x64` pesa unos 35 MB y pnpm instala las dependencias opcionales por
  defecto. Fuera de Docker, quien no quiera bajarlo puede instalar con `--no-optional`. Las imágenes ya no lo traen
  salvo que se construyan con `VOICE_PARAKEET=1` (fase 8).

## Fase 8: órdenes frecuentes sin LLM (26-12-2026)

El atajo de voz (`packages/voice-server/src/quick-intents.ts`) toma la idea, no el código, de
[Speech-to-Phrase](https://github.com/OHF-Voice/speech-to-phrase) y [hassil](https://github.com/OHF-Voice/hassil) de
Home Assistant (Apache-2.0): reconocer un conjunto cerrado de frases con plantillas antes de llamar a un modelo, y
solo cuando la frase entera coincide. Aquí son unas pocas expresiones regulares propias en español (hora, fecha,
volumen y "para"); todo lo demás sigue yendo al LLM. No se agrega dependencia ni se copió código ni plantillas.

## Fase 8: voz Kokoro en español en el mismo proceso (26-12-2026)

| Pieza | Versión | Licencia | Para qué | Cómo entra |
|---|---|---|---|---|
| Kokoro v1.0 (hexgrad/Kokoro-82M), ONNX de sherpa-onnx | `kokoro-multi-lang-v1_0` (fp32) y `kokoro-int8-multi-lang-v1_0` | Apache-2.0 (modelo y voces) | Voz más natural en español: `ef_dora`, `em_alex`, `em_santa` | Fuera del repo y de la imagen; `TTS_ENGINE=kokoro` y `TTS_MODEL_DIR` |
| `sherpa-onnx-node` | 2.0.4 (ya estaba, PR #78) | Apache-2.0 | `OfflineTts` con Kokoro, cargado con `import()` solo con `TTS_ENGINE=kokoro` | Dependencia opcional de `@social-pilot/voice-backend` |

- **Fuente:** release `tts-models` de <https://github.com/k2-fsa/sherpa-onnx> (Hugging Face está bloqueado en este
  entorno). Los dos archivos traen `LICENSE` Apache-2.0 y su README apunta a `Kokoro-82M`; los metadatos del modelo
  dan los números de voz (`ef_dora`=28, `em_alex`=29, `em_santa`=53) y la fuente de la conversión,
  `thewh1teagle/kokoro-onnx`. Kokoro-82M se publica como Apache-2.0, voces incluidas; la ficha de Hugging Face no se
  pudo releer hoy. Ninguna voz en español trae otra licencia en lo bajado.
- **Sin espeak-ng:** sherpa-onnx 2.x ya no lo usa (es GPL-3.0) y para el español pide los fonemas hechos. Por eso
  `packages/voice-backend/src/tts/spanish-phonemes.ts` (propio) pasa el texto a IPA con reglas del español neutro
  (seseo, yeísmo, dígrafos, b/d/g suaves, diptongos y acento por tildes) y los números a palabras. El
  `espeak-ng-data` que viene en el archivo no se usa.
- **Piper sigue por defecto.** Kokoro se elige con `TTS_ENGINE=kokoro`; `TTS_VOICE`, `TTS_SPEED` y `TTS_THREADS`
  son opcionales. Si están los dos modelos, se usa el fp32, que aquí fue más rápido.

**Medición** (26-12-2026, `sherpa-onnx-node` 2.0.4, 2 hilos, CPU x86 de 4 núcleos **compartida con otros tres
agentes**, carga media entre 2,4 y 3,1). Cinco frases en español neutro, la misma frase de calentamiento antes,
tiempo hasta el primer audio (TTFA) desde que se llama a `speak` y factor de tiempo real (RTF = tiempo de síntesis /
duración del audio; menos de 1 es más rápido que el habla). Piper se midió con el mismo método: la voz
`vits-piper-es_MX-claude-high` del mismo release (dataset HirCoir, Apache-2.0), en sherpa-onnx y con los mismos
fonemas.

| Motor y voz | Carga | TTFA mediana (mín–máx) | RTF |
|---|---|---|---|
| Kokoro fp32, `ef_dora` | 1,9 s | 1,78 s (0,95–1,99) | 0,46 |
| Kokoro fp32, `em_alex` | 1,6 s | 1,55 s (0,78–2,41) | 0,47 |
| Kokoro int8, `ef_dora` | 2,0 s | 3,91 s (1,92–4,89) | 1,10 |
| Kokoro int8, `em_alex` | 2,0 s | 5,13 s (2,73–5,63) | 1,39 |
| Piper `es_MX-claude-high` (sherpa-onnx) | 1,0 s | 0,39 s (0,17–0,46) | 0,10 |

- El audio sale por oración: el primer trozo llega cuando termina la primera oración, por eso el TTFA crece con
  su largo. Con el int8 el RTF pasa de 1 y una respuesta larga tendría huecos: en esta CPU no conviene.
- **Inteligibilidad:** las 25 muestras (Kokoro fp32 e int8 con las dos voces, y Piper) se transcribieron con
  Parakeet TDT 0.6B v3 y salieron iguales al texto, salvo comas y cifras («24», «9»). No es una prueba de
  naturalidad: nadie las escuchó todavía.
- **Conclusión:** Kokoro fp32 sirve como opción si se acepta 1,5 a 2 s más de espera antes de la primera frase;
  Piper sigue siendo el default para respuestas rápidas. Las muestras WAV quedaron fuera del repo.


## Cámara: saludo por cara (29-12-2026)

**`@vladmandic/face-api` 1.7.15 (MIT), en uso.** Detecta y compara caras en el navegador con TensorFlow.js, sin
servidor. Se eligió porque trae los modelos en el paquete (unos 7 MB los tres que se usan) y no baja nada de otro sitio.
Se carga solo al registrar una cara o con el saludo encendido. Riesgos: la última versión es de febrero de 2025, y se
engaña con una foto (por eso solo saluda). No se verificó por separado con qué datos se entrenaron los pesos.
