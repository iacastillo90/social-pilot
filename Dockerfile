# syntax=docker/dockerfile:1
# Imagen única del monorepo con cuatro destinos:
#   backend  API HTTP del dashboard (y servidor MCP por stdio con otro comando)
#   web      dashboard estático servido por nginx, que reenvía /api al backend
#   voice    servidor WebSocket del asistente de voz con whisper.cpp real
#
# Bases con versión exacta: una actualización es un cambio visible en el diff (y la
# CI la revisa con Trivy). Para cambiarlas: --build-arg NODE_ALPINE_IMAGE=...
ARG NODE_ALPINE_IMAGE=node:24.24.0-alpine3.25
ARG NODE_DEBIAN_IMAGE=node:24.24.0-bookworm-slim
ARG DEBIAN_IMAGE=debian:12.15-slim
ARG NGINX_IMAGE=nginx:1.30.9-alpine

FROM ${NODE_ALPINE_IMAGE} AS build
WORKDIR /app
# El almacén de pnpm queda en una caché de BuildKit: no entra en ninguna capa.
ENV npm_config_store_dir=/pnpm/store
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig*.json ./
COPY packages/core/package.json packages/core/
COPY packages/adapters/package.json packages/adapters/
COPY packages/mcp-server/package.json packages/mcp-server/
COPY packages/assistant/package.json packages/assistant/
COPY packages/api/package.json packages/api/
COPY packages/voice-backend/package.json packages/voice-backend/
COPY packages/voice-server/package.json packages/voice-server/
COPY apps/dashboard/package.json apps/dashboard/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile
COPY packages packages
COPY apps apps
COPY scripts scripts
RUN pnpm build && pnpm --filter @social-pilot/dashboard build

# whisper.cpp compilado en glibc para el destino Debian de la voz. Las herramientas
# de compilación se quedan en esta etapa: a la imagen final solo pasan los binarios.
FROM ${DEBIAN_IMAGE} AS whisper
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake git curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ARG WHISPER_CPP_REF=v1.9.6
RUN git clone --depth 1 --branch ${WHISPER_CPP_REF} https://github.com/ggml-org/whisper.cpp.git /opt/whisper.cpp
RUN cmake -S /opt/whisper.cpp -B /opt/whisper.cpp/build \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF \
      -DWHISPER_BUILD_TESTS=OFF \
      -DWHISPER_BUILD_EXAMPLES=ON \
      -DWHISPER_BUILD_SERVER=ON \
 && cmake --build /opt/whisper.cpp/build --config Release --target whisper-cli whisper-server -j"$(nproc)"

# Modelo de whisper, en una etapa aparte: cambiarlo no recompila whisper.cpp.
FROM ${DEBIAN_IMAGE} AS whisper-model
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# base, small o large-v3-turbo-q5_0. El SHA-1 de cada uno es el que publica whisper.cpp
# en models/README.md; WHISPER_MODEL_SHA1 solo hace falta para reemplazarlo.
ARG WHISPER_MODEL=base
ARG WHISPER_MODEL_SHA1=
RUN case "${WHISPER_MODEL}" in \
      base) sha1=465707469ff3a37a2b9b8d8f89f2f99de7299dac ;; \
      small) sha1=55356645c2b361a969dfd0ef2c5a50d530afd8d5 ;; \
      large-v3-turbo-q5_0) sha1=e050f7970618a659205450ad97eb95a18d69c9ee ;; \
      *) echo "WHISPER_MODEL inválido: '${WHISPER_MODEL}'. Valores posibles: base, small, large-v3-turbo-q5_0." >&2; exit 1 ;; \
    esac \
 && sha1="${WHISPER_MODEL_SHA1:-$sha1}" \
 && mkdir -p /opt/models \
 && curl -fsSL -o "/opt/models/ggml-${WHISPER_MODEL}.bin" \
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${WHISPER_MODEL}.bin" \
 && { echo "${sha1}  /opt/models/ggml-${WHISPER_MODEL}.bin" | sha1sum -c - \
      || { echo "El SHA-1 de ggml-${WHISPER_MODEL}.bin no es ${sha1}. Si definiste WHISPER_MODEL_SHA1, revisa que sea el de este modelo." >&2; exit 1; }; }

# Solo dependencias de producción (sin devDependencies) para backend y voz.
FROM ${NODE_ALPINE_IMAGE} AS prod-deps
WORKDIR /app
ENV npm_config_store_dir=/pnpm/store
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/adapters/package.json packages/adapters/
COPY packages/mcp-server/package.json packages/mcp-server/
COPY packages/assistant/package.json packages/assistant/
COPY packages/api/package.json packages/api/
COPY packages/voice-backend/package.json packages/voice-backend/
COPY packages/voice-server/package.json packages/voice-server/
COPY apps/dashboard/package.json apps/dashboard/
# VOICE_PARAKEET=0 (default) instala sin dependencias opcionales: deja afuera sherpa-onnx-node
# y su binario con ONNX Runtime (unos 35 MB), que solo usa STT_ENGINE=parakeet. Con 1 entran
# (ver "Transcripción con Parakeet en Docker" en docs/DEPLOY.md). Lo único más que se va con 0
# es supports-color, opcional de debug, que sin él solo no colorea.
ARG VOICE_PARAKEET=0
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    case "${VOICE_PARAKEET}" in \
      0) optional="--no-optional" ;; \
      1) optional="" ;; \
      *) echo "VOICE_PARAKEET inválido: '${VOICE_PARAKEET}'. Valores posibles: 0, 1." >&2; exit 1 ;; \
    esac \
 && pnpm install --frozen-lockfile --prod --filter "./packages/**" ${optional}

FROM ${NODE_ALPINE_IMAGE} AS backend
LABEL org.opencontainers.image.title="social-pilot-backend" \
      org.opencontainers.image.source="https://github.com/iacastillo90/social-pilot" \
      org.opencontainers.image.licenses="Apache-2.0"
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    SOCIAL_PILOT_STORAGE_DIR=/data
WORKDIR /app
COPY --from=prod-deps /app ./
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/packages/adapters/dist packages/adapters/dist
COPY --from=build /app/packages/mcp-server/dist packages/mcp-server/dist
COPY --from=build /app/packages/assistant/dist packages/assistant/dist
COPY --from=build /app/packages/api/dist packages/api/dist
# En ejecución solo hace falta node: npm, npx, corepack y yarn se van (menos
# superficie y menos avisos de Trivy por las dependencias que traen adentro).
# El código queda de root y solo lectura para el usuario node; /data es lo único suyo.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/api/ready || exit 1
STOPSIGNAL SIGTERM
CMD ["node", "packages/api/dist/main.js"]

FROM ${NGINX_IMAGE} AS web
LABEL org.opencontainers.image.title="social-pilot-web" \
      org.opencontainers.image.source="https://github.com/iacastillo90/social-pilot" \
      org.opencontainers.image.licenses="Apache-2.0"
# Nombres con los que se entra al dashboard (separados por espacios). Otro Host recibe 444.
ENV DASHBOARD_HOSTNAMES="localhost 127.0.0.1"
RUN rm -f /etc/nginx/conf.d/default.conf
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/dashboard/dist /usr/share/nginx/html
EXPOSE 80
# /healthz responde en el servidor por defecto, con cualquier Host: no depende de
# DASHBOARD_HOSTNAMES y no devuelve nada del dashboard.
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1

# Piper y su voz, descargados y verificados en una etapa aparte: curl no llega a la
# imagen final.
FROM ${DEBIAN_IMAGE} AS piper
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ARG PIPER_VERSION=2023.11.14-2
# SHA-256 del binario de Piper de esa versión; cambia junto con PIPER_VERSION.
ARG PIPER_SHA256=a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992
ARG PIPER_VOICE=es_AR-daniela-high
# Commit fijo del repositorio de voces y SHA-256 de cada archivo (el del .onnx es
# el que publica Hugging Face). Si cambiás PIPER_VOICE, pasá sus hashes también.
ARG PIPER_VOICES_REV=614fc090ceb399b07c52e6c9e4c8cc6523a44b9f
ARG PIPER_VOICE_SHA256=7ceb1fc0dab349418c5b54a639ae9ee595212d7c9ea422220d8419163d5cc985
ARG PIPER_VOICE_JSON_SHA256=aedbf69647e1d754c62ecf8e0366ca5f16af3e768e3c6b5329af6eb6bde3852b
RUN mkdir -p /opt/piper/models \
 && curl -fsSL -o /tmp/piper.tar.gz \
      "https://github.com/rhasspy/piper/releases/download/${PIPER_VERSION}/piper_linux_x86_64.tar.gz" \
 && echo "${PIPER_SHA256}  /tmp/piper.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/piper.tar.gz -C /opt \
 && rm /tmp/piper.tar.gz \
 && curl -fsSL -o "/opt/piper/models/${PIPER_VOICE}.onnx" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/es/es_AR/daniela/high/${PIPER_VOICE}.onnx" \
 && curl -fsSL -o "/opt/piper/models/${PIPER_VOICE}.onnx.json" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/es/es_AR/daniela/high/${PIPER_VOICE}.onnx.json" \
 && printf '%s  %s\n%s  %s\n' \
      "${PIPER_VOICE_SHA256}" "/opt/piper/models/${PIPER_VOICE}.onnx" \
      "${PIPER_VOICE_JSON_SHA256}" "/opt/piper/models/${PIPER_VOICE}.onnx.json" | sha256sum -c -

# Servidor WebSocket del asistente de voz (STT whisper.cpp + TTS Piper + LLM/MCP).
# Base Debian porque el release oficial de Piper es glibc; whisper-server y whisper-cli
# (su respaldo) se compilan en glibc para que corran en esta imagen.
FROM ${NODE_DEBIAN_IMAGE} AS voice
LABEL org.opencontainers.image.title="social-pilot-voice" \
      org.opencontainers.image.source="https://github.com/iacastillo90/social-pilot" \
      org.opencontainers.image.licenses="Apache-2.0"
ARG WHISPER_MODEL=base
ARG PIPER_VOICE=es_AR-daniela-high
ENV NODE_ENV=production \
    VOICE_PORT=8790 \
    VOICE_HOST=0.0.0.0 \
    WHISPER_SERVER_BIN=/opt/whisper/whisper-server \
    WHISPER_CPP_BIN=/opt/whisper/whisper-cli \
    WHISPER_MODEL=${WHISPER_MODEL} \
    WHISPER_MODEL_PATH=/opt/whisper/models/ggml-${WHISPER_MODEL}.bin \
    PIPER_BIN=/opt/piper/piper \
    PIPER_MODELS_DIR=/opt/piper/models \
    PIPER_VOICE=${PIPER_VOICE} \
    LD_LIBRARY_PATH=/opt/piper \
    SOCIAL_PILOT_STORAGE_DIR=/data
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates ffmpeg libgomp1 libstdc++6 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=prod-deps /app ./
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/packages/assistant/dist packages/assistant/dist
COPY --from=build /app/packages/voice-backend/dist packages/voice-backend/dist
COPY --from=build /app/packages/voice-server/dist packages/voice-server/dist
COPY packages/voice-server/models packages/voice-server/models
COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY --from=whisper /opt/whisper.cpp/build/bin/whisper-server /opt/whisper/whisper-server
COPY --from=whisper /opt/whisper.cpp/build/bin/whisper-cli /opt/whisper/whisper-cli
COPY --from=whisper-model /opt/models/ggml-${WHISPER_MODEL}.bin /opt/whisper/models/ggml-${WHISPER_MODEL}.bin
COPY --from=piper /opt/piper /opt/piper
# Binarios y modelos quedan de root (solo lectura para node); /data es lo único suyo.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8790
# El WebSocket no tiene ruta HTTP de salud: basta con que el puerto acepte conexiones.
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "require('node:net').connect(8790, '127.0.0.1').on('connect', () => process.exit(0)).on('error', () => process.exit(1))"]
STOPSIGNAL SIGTERM
CMD ["node", "packages/voice-server/dist/main.js"]
