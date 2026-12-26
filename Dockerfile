# syntax=docker/dockerfile:1
# Imagen única del monorepo con cuatro destinos:
#   backend  API HTTP del dashboard (y servidor MCP por stdio con otro comando)
#   web      dashboard estático servido por nginx, que reenvía /api al backend
#   voice    servidor WebSocket del asistente de voz con whisper.cpp real

FROM node:24-alpine AS build
WORKDIR /app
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
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps apps
COPY scripts scripts
RUN pnpm build && pnpm --filter @social-pilot/dashboard build

# whisper.cpp compilado en glibc para el destino Debian de la voz.
FROM debian:bookworm-slim AS whisper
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
FROM debian:bookworm-slim AS whisper-model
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

# Solo dependencias de producción para el backend.
FROM node:24-alpine AS prod-deps
WORKDIR /app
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
RUN pnpm install --frozen-lockfile --prod --filter "./packages/**"

FROM node:24-alpine AS backend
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
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8787/api/ready || exit 1
CMD ["node", "packages/api/dist/main.js"]

FROM nginx:1.29-alpine AS web
# Nombres con los que se entra al dashboard (separados por espacios). Otro Host recibe 444.
ENV DASHBOARD_HOSTNAMES="localhost 127.0.0.1"
RUN rm -f /etc/nginx/conf.d/default.conf
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/dashboard/dist /usr/share/nginx/html
EXPOSE 80

# Servidor WebSocket del asistente de voz (STT whisper.cpp + TTS Piper + LLM/MCP).
# Base Debian porque el release oficial de Piper es glibc; whisper-server y whisper-cli
# (su respaldo) se compilan en glibc para que corran en esta imagen.
FROM node:24-bookworm-slim AS voice
ARG WHISPER_MODEL=base
ARG PIPER_VERSION=2023.11.14-2
# SHA-256 del binario de Piper de esa versión; cambia junto con PIPER_VERSION.
ARG PIPER_SHA256=a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992
ARG PIPER_VOICE=es_AR-daniela-high
# Commit fijo del repositorio de voces y SHA-256 de cada archivo (el del .onnx es
# el que publica Hugging Face). Si cambiás PIPER_VOICE, pasá sus hashes también.
ARG PIPER_VOICES_REV=614fc090ceb399b07c52e6c9e4c8cc6523a44b9f
ARG PIPER_VOICE_SHA256=7ceb1fc0dab349418c5b54a639ae9ee595212d7c9ea422220d8419163d5cc985
ARG PIPER_VOICE_JSON_SHA256=aedbf69647e1d754c62ecf8e0366ca5f16af3e768e3c6b5329af6eb6bde3852b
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
 && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg libgomp1 libstdc++6 \
 && rm -rf /var/lib/apt/lists/*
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
RUN mkdir -p /data && chown -R node:node /data /opt/whisper /opt/piper
USER node
VOLUME ["/data"]
EXPOSE 8790
CMD ["node", "packages/voice-server/dist/main.js"]
