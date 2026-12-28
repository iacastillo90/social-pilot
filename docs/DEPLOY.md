# Despliegue en producción

Guía para dejar social-pilot en un servidor propio, con dominio y HTTPS, para una persona.
Todos los contenedores publican sus puertos solo en `127.0.0.1`: lo único que se abre a Internet
es el proxy con TLS de esta guía.

```
Internet ──443──> Caddy (TLS, en el servidor) ──> 127.0.0.1:8090 nginx (web)
                                                       ├── /api   -> backend:8787
                                                       └── /voice -> voice:8790 (wss del ESP32 y del panel)
```

## 1. Requisitos

- Un servidor con Docker y Docker Compose, y un dominio que apunte a su IP (por ejemplo `pilot.tudominio.com`).
- Puertos 80 y 443 abiertos para el proxy. Nada más.

## 2. Variables de entorno

```bash
cp .env.example .env
```

Completá en `.env` antes del primer arranque:

| Variable | Valor | Por qué |
|---|---|---|
| `PUBLIC_URL` | `https://pilot.tudominio.com` | Redirect de OAuth de LinkedIn y enlaces firmados de imágenes para Instagram (exige https). |
| `DASHBOARD_HOSTNAMES` | `pilot.tudominio.com` | nginx corta cualquier otro `Host` (protección contra DNS rebinding). |
| `DASHBOARD_TOKEN` | `openssl rand -hex 32` | Token del panel. Si lo dejás vacío se genera en el volumen. |
| `SOCIAL_PILOT_SECRET_KEY` | `openssl rand -hex 32` | Cifra las credenciales de las redes. Definida, el volumen robado no alcanza para leerlas. Con `NODE_ENV=production` (así arranca la imagen) el backend no arranca si tiene menos de 32 caracteres. **Ponela antes de cargar credenciales**: si la cambiás después, hay que cargarlas de nuevo. Guardala fuera del servidor. |
| `MCP_HTTP_TOKEN`, `VOICE_AUTH_TOKEN` | `openssl rand -hex 32` | Si usás los perfiles `mcp` o `voice`. |
| `VOICE_ALLOWED_ORIGINS` | `https://pilot.tudominio.com` | Orígenes de navegador que pueden abrir la voz. |
| `VOICE_MAX_SESSIONS`, `VOICE_STT_CONCURRENCY` | `16`, `2` | Conexiones de voz abiertas a la vez y transcripciones simultáneas de whisper. `whisper-server` atiende de a una, así que subir la segunda solo sirve con `WHISPER_ENGINE=cli`, y pide más CPU y memoria (`mem_limit` del servicio `voice`). |
| `MINIO_ROOT_PASSWORD` | `openssl rand -hex 24` | Solo si usás MinIO. No tiene valor por defecto. |
| `TELEGRAM_*` | ver `.env.example` | Opcional: chat con el asistente (cuentas emparejadas con código) y, con las dos listas, aprobaciones solo para esos usuarios y chats. |

`.env.freellmapi`: copiá `.env.freellmapi.example` y completá `ENCRYPTION_KEY` si usás el perfil `llm` o
`voice`. La imagen de FreeLLMAPI está fijada por versión y digest en `docker-compose.yml`; para
actualizarla, revisá sus cambios y cambiá las dos cosas a la vez. Si preferís un proveedor pago
compatible con OpenAI, apuntá `LLM_BASE_URL` a él y no levantes ese contenedor.

## 3. HTTPS con Caddy

Caddy pide y renueva el certificado solo. En el servidor (fuera de Docker o en su propio contenedor con
`network_mode: host`), `/etc/caddy/Caddyfile`:

```
pilot.tudominio.com {
	encode zstd gzip
	header Strict-Transport-Security "max-age=31536000; includeSubDomains"
	reverse_proxy 127.0.0.1:8090
}
```

Caddy pasa el WebSocket de `/voice` sin configuración extra. El panel ya manda su propia CSP,
`X-Frame-Options`, `Referrer-Policy` y `Permissions-Policy` desde nginx.

nginx además limita cada IP a 10 peticiones por segundo a `/api/` (ráfagas de hasta 40), una apertura de
voz por segundo y 30 conexiones a la vez; al pasarse responde 429. Toma la IP real de `X-Forwarded-For`
solo cuando la petición viene de una red privada, como Caddy en la misma máquina. Si pones otro proxy
delante, que mande esa cabecera.

Levantá el proyecto:

```bash
docker compose config --quiet                                  # valida compose y .env antes de arrancar
docker compose up --build -d                                   # panel y API
docker compose --profile voice up --build -d                   # voz, MCP por HTTP y LLM (opcional)
docker compose ps                                              # todos en "healthy" en menos de un minuto
```

`web` espera a que el backend esté `healthy` y `voice` a que lo esté `mcp-http`. Cada imagen trae su
propio `HEALTHCHECK`: el backend en `/api/ready`, nginx en `/healthz` (responde con cualquier `Host` y no
devuelve nada del panel) y la voz comprobando que el puerto del WebSocket acepte conexiones.

## 4. El ESP32 en producción

En **Ajustes > Dispositivos**, agregá el equipo y copiá el token. En el portal del equipo, el servidor es
`wss://pilot.tudominio.com/voice`: va cifrado por el mismo proxy y no hace falta abrir el puerto 8790.

Solo para pruebas en la red local sin dominio: `VOICE_BIND=0.0.0.0` en `.env` publica el puerto de voz
en la LAN y el equipo usa `ws://IP-DEL-SERVIDOR:8790`. Ahí el token viaja sin cifrar; no lo uses
en una red que no controles.

## 4.1 Transcripción con Parakeet en Docker

La imagen `voice` transcribe con whisper.cpp y, por defecto, no trae `sherpa-onnx-node` (unos 35 MB con su
ONNX Runtime). Para usar Parakeet TDT 0.6B v3 (`STT_ENGINE=parakeet`):

1. Bajá el modelo **fuera del repo**, por ejemplo a `/srv/social-pilot/models` en el servidor. La conversión a
   ONNX int8 de sherpa-onnx está en el release `asr-models` de <https://github.com/k2-fsa/sherpa-onnx>
   (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`). La carpeta tiene que tener `encoder*.onnx`,
   `decoder*.onnx`, `joiner*.onnx` y `tokens.txt`. No la subas al repo ni la copies a la imagen.
2. En `.env`:

   ```bash
   VOICE_PARAKEET=1
   STT_ENGINE=parakeet
   STT_MODEL_DIR=/opt/models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8
   # STT_THREADS=2
   ```

3. Montá la carpeta en solo lectura con un `docker-compose.override.yml` (Compose lo lee solo):

   ```yaml
   services:
     voice:
       volumes:
         - /srv/social-pilot/models:/opt/models:ro
   ```

4. Reconstruí la imagen: `docker compose --profile voice up --build -d voice`. `VOICE_PARAKEET` es un
   argumento de construcción (`0` o `1`; otro valor corta la construcción): cambiarlo en `.env` no hace nada
   hasta reconstruir. Sin Compose: `docker build --target voice --build-arg VOICE_PARAKEET=1 .`.

Si falta el paquete (imagen construida con `0`) o la carpeta, el registro de `voice` lo dice al arrancar y la
primera frase vuelve con el error. Whisper sigue igual en las dos variantes.

**Crédito del modelo (CC-BY-4.0):** «Parakeet TDT 0.6B v3, de NVIDIA, bajo CC-BY-4.0
(<https://creativecommons.org/licenses/by/4.0/>); convertido a ONNX por el proyecto sherpa-onnx». Si
redistribuís el modelo o una imagen que lo traiga, mantené este crédito. El resto de las licencias (sherpa-onnx,
ONNX Runtime) está en `THIRD_PARTY_NOTICES.md`.

## 5. Respaldos

Todo el estado vive en el volumen `social-pilot-data` (cola, auditoría, cupos, perfil, conversaciones,
organizador, rutinas en `assistant/routines/*.yaml`, habilidades en `assistant/skills/*.md`, credenciales cifradas, tokens y medios en disco). Las escrituras son atómicas y durables, así
que una copia en caliente es consistente archivo por archivo; para una copia exacta de todo, pará el backend
unos segundos. La auditoría rota sola (`audit.jsonl` y hasta 10 archivos `audit-*.jsonl` de 5 MiB).

```bash
# Copia diaria (por ejemplo con cron a las 03:00)
docker compose stop backend mcp-http voice
docker run --rm -v social-pilot_social-pilot-data:/data:ro -v "$PWD/backups":/backup alpine \
  tar czf "/backup/social-pilot-$(date +%F).tgz" -C /data .
docker compose start backend mcp-http voice
```

- Sacá la copia del servidor (otro disco, S3, etc.) y guardá unas cuantas fechas.
- Si no definiste `SOCIAL_PILOT_SECRET_KEY`, la clave de las credenciales (`secret.key`) va dentro de la copia:
  protegé la copia como una contraseña.
- Con MinIO, respaldá también el volumen `social-pilot_social-pilot-minio`.
- Con el perfil `llm` o `voice`, respaldá también `social-pilot_freellmapi-data` (las claves de FreeLLMAPI,
  cifradas con la `ENCRYPTION_KEY` de `.env.freellmapi`: guardá esa clave aparte).
- Probá restaurar al menos una vez:

```bash
docker compose down
docker run --rm -v social-pilot_social-pilot-data:/data -v "$PWD/backups":/backup alpine \
  sh -c 'rm -rf /data/* && tar xzf /backup/social-pilot-AAAA-MM-DD.tgz -C /data'
docker compose up -d
```

El nombre del volumen lleva delante el nombre del proyecto de Compose (`docker volume ls` lo muestra).

## 6. Actualizar

```bash
git pull
docker compose build && docker compose up -d
```

Antes de actualizar, hacé una copia (sección 5). `docker compose logs -f backend` muestra los errores;
todos los servicios se reinician solos (`restart: unless-stopped`). El chequeo de salud del backend usa
`/api/ready`, que prueba leer y escribir en el volumen: un disco lleno o de solo lectura lo deja `unhealthy`.
Los registros son una línea JSON por evento; `LOG_LEVEL=debug` en `.env` da más detalle. Un error 500 en el
panel trae un `requestId`: buscalo en esos registros (`docker compose logs backend | grep <requestId>`).

Si el servidor se cae mientras publica, al volver marca esa publicación como fallida y lo avisa en el panel.
Queda como "Resultado incierto" y no la reintenta: revisá en la red si salió antes de publicarla de nuevo.

Los contenedores corren sin privilegios nuevos (`no-new-privileges`), los de Node sin capacidades de Linux,
y cada uno con tope de memoria y de procesos (ver `x-hardening` en `docker-compose.yml`). Si un servicio
se reinicia solo por memoria (`docker compose ps` muestra `OOMKilled`), subí su `mem_limit`.

Además:

- **Sistema de archivos de solo lectura** en backend, MCP, voz y nginx. Solo se escribe en el volumen
  `/data` y en un `/tmp` en memoria (64 MB; 256 MB en la voz, donde `whisper-cli` deja el audio de cada
  frase). nginx escribe su config generada, el pid y sus temporales también en memoria. Un error
  `EROFS` o `Read-only file system` en los registros indica que algo intentó escribir fuera de esos lugares.
- **Usuario sin privilegios**: los servicios Node corren como `node` (uid 1000). El código, los binarios
  de whisper y Piper y los modelos son de root y solo lectura para ese usuario. nginx arranca como root
  solo para preparar la config y atiende con su usuario `nginx`.
- **Sin gestores de paquetes en ejecución**: las imágenes finales no traen npm, npx, corepack ni yarn, y
  la de voz tampoco curl. Las herramientas de compilación de whisper.cpp quedan en su etapa.
- **`init: true`**: un proceso init recoge los procesos hijos (whisper-server, piper, ffmpeg) y reenvía
  las señales, así `docker compose stop` apaga limpio dentro de `stop_grace_period` (20 s).
- **Registros con tope**: 5 archivos de 10 MB por contenedor (`x-logging`), para no llenar el disco.
- **Bases con versión exacta** (`NODE_ALPINE_IMAGE`, `NODE_DEBIAN_IMAGE`, `DEBIAN_IMAGE` y
  `NGINX_IMAGE` al principio del `Dockerfile`). Dependabot propone las nuevas cada semana; también se
  pueden cambiar en el momento con `--build-arg`.

Las descargas de la imagen de voz se verifican: el modelo de whisper con el SHA-1 que publica
whisper.cpp, Piper con su SHA-256 y la voz de Piper desde un commit fijo de su repositorio, con el SHA-256
que publica Hugging Face. El SHA-1 de whisper se elige solo según `WHISPER_MODEL`
(`base`, `small` o `large-v3-turbo-q5_0`). Si cambiás `PIPER_VERSION` o `PIPER_VOICE`, pasá los hashes
nuevos con `--build-arg` (`PIPER_SHA256`, `PIPER_VOICE_SHA256` y
`PIPER_VOICE_JSON_SHA256`). Dependabot abre cada semana los PR de
dependencias, acciones e imágenes base; las versiones mayores de Node, TypeScript, ESLint y Vitest se suben a
mano. La CI corre `pnpm audit` y frena ante un aviso nuevo.

La CI también construye las tres imágenes, las prueba con las mismas restricciones que
`docker-compose.yml` (solo lectura, sin capacidades, no root) y las revisa con
[Trivy](https://github.com/aquasecurity/trivy) (Apache-2.0). Solo frena ante una vulnerabilidad
**crítica que ya tiene arreglo publicado**; el resto queda en el registro del trabajo. Además deja el
SBOM (lista de componentes, CycloneDX) de cada imagen como artefacto `sbom-imagenes`. Para revisar una
imagen en tu máquina antes de desplegar:

```bash
docker compose build
trivy image --severity CRITICAL,HIGH --ignore-unfixed social-pilot-backend   # el nombre sale de `docker images`
```

### Actualizar paso a paso

1. Copia de respaldo (sección 5) y anotá el commit actual: `git rev-parse HEAD`.
2. `git pull` y revisá los cambios de `.env.example` y de `docker-compose.yml` (variables nuevas).
3. `docker compose config --quiet` para validar.
4. `docker compose build --pull` (trae también las bases parcheadas) y `docker compose up -d`.
5. `docker compose ps` hasta ver todos `healthy`, y una prueba en el panel.
6. Si algo falla: `git checkout <commit anotado>`, `docker compose build && docker compose up -d` y, si
   el volumen cambió de formato, restaurá la copia.
7. `docker image prune` para borrar las imágenes viejas cuando todo funcione.

## 6.1 Conectores MCP externos

En **Ajustes > Conectores** se agrega un servidor MCP por su URL de Streamable HTTP. Por internet tiene que
ser `https`; dentro de tu red se acepta `http` a localhost, IP privada o el nombre de un contenedor de la
misma red de Docker.

Muchos servidores MCP solo hablan por stdio. Para usarlos, córrelos en su propio contenedor detrás de un
puente stdio → Streamable HTTP (por ejemplo `supergateway` o `mcp-proxy`) en la red de Docker del proyecto,
y agrega `http://<contenedor>:<puerto>/mcp` como conector. Así el servidor externo no corre dentro de la
API, no ve sus variables de entorno y se reinicia por su cuenta. Sus credenciales (por ejemplo el OAuth de
Google) van en ese contenedor, no en el repositorio; si el puente pide un token, guárdalo como token del
conector.

Antes de dejarlo encendido, revisa la tabla de permisos: el permiso por defecto sale de lo que el servidor
declara (`readOnlyHint`), y un servidor mal hecho puede marcar como lectura algo que escribe.

## 7. Antes de abrirlo a uso real

- [ ] `docker compose config --quiet` sin errores y `docker compose ps` con todo en `healthy`.
- [ ] `.env` con permisos `600`, fuera de cualquier copia pública y sin valores de ejemplo.
- [ ] `DASHBOARD_TOKEN`, `MCP_HTTP_TOKEN` y `VOICE_AUTH_TOKEN` definidos (o leídos del volumen y guardados).
- [ ] `ss -tlnp` en el servidor: solo el proxy escucha en `0.0.0.0` (80 y 443); los contenedores en `127.0.0.1`.
- [ ] El trabajo "Compose e imágenes" de la CI en verde para el commit que desplegás (incluye Trivy).
- [ ] HTTPS funcionando y `PUBLIC_URL` en https.
- [ ] `SOCIAL_PILOT_SECRET_KEY` definida y guardada fuera del servidor.
- [ ] Copia de respaldo hecha y restaurada una vez.
- [ ] Cada red probada con una cuenta real: borrador, aprobación y publicación (LinkedIn, Facebook,
      Instagram, TikTok en `SELF_ONLY`, WhatsApp dentro de la ventana de 24 h).
- [ ] Telegram probado: una conversación desde tu cuenta, un código de una cuenta nueva aprobado en
      **Ajustes > Telegram** y, si usás las listas, un botón de aprobación desde el chat permitido.
- [ ] Cada conector MCP probado con **Probar** y con su tabla de permisos revisada.
- [ ] Horas de silencio de **Organizador > Rutinas** ajustadas a tu horario (por defecto de 22:00 a 08:00
      en `SOCIAL_PILOT_TIMEZONE`) y una rutina corrida con **Correr ahora**.
- [ ] ESP32-S3 conectado por `wss://` y probado: "Hi ESP", conversación, botón Aprobar y un recordatorio con el Wi-Fi cortado.

## 8. Riesgos conocidos

- El cliente de MinIO (`minio@8.0.7`, la última versión) trae dependencias con avisos moderados y uno
  alto de denegación de servicio (`stream-json`, `decode-uri-component`). Solo procesan respuestas de tu
  propio servidor MinIO, que no está expuesto, así que el riesgo es bajo; el almacenamiento por defecto
  (disco) no los usa. Se revisa cuando MinIO publique una versión nueva. Están anotados uno por uno en
  `auditConfig.ignoreGhsas` de `pnpm-workspace.yaml`, así que un aviso nuevo sí frena la CI.

- El token del panel se guarda en el navegador. La CSP impide cargar código ajeno, pero no uses el panel
  en un equipo compartido.
