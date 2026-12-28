# Archivos del computador

El asistente puede buscar, leer, crear, editar y borrar archivos de las carpetas que elijas. Lo hace un servidor chico
que corre en tu computador (no en Docker) y se agrega como conector.

| Qué | Cómo queda |
|-----|------------|
| Listar, buscar por nombre o por contenido, leer | Directo |
| Crear, editar, borrar, recuperar de la papelera | Espera tu aprobación en **Hoy** |
| Lo que está fuera de tus carpetas, lo oculto (`.ssh`, `.env`) y los enlaces simbólicos | Rechazado |

## Ponerlo en marcha

Necesitas Node.js 24 o más nuevo y este repositorio en el computador que tiene los archivos. Usa la ruta completa de
cada carpeta; puedes pasar varias. Deja la ventana abierta mientras lo uses.

**Windows** (PowerShell):

```powershell
corepack pnpm install
corepack pnpm start:files "C:\Users\TuUsuario\Documents\SocialPilot"
```

**Linux:**

```bash
corepack pnpm install
corepack pnpm start:files "$HOME/Documentos/SocialPilot"
```

En otra ventana, muestra la contraseña, que se genera la primera vez:

```bash
corepack pnpm start:files --show-token
```

En **Ajustes > Conectores** agrega uno con nombre `Archivos`, esa contraseña como token y esta dirección:

| Dónde corre Social Pilot | Dirección |
|--------------------------|-----------|
| Docker Desktop (Windows, Mac o Linux) | `http://host.docker.internal:8791/mcp` |
| Sin Docker, en el mismo computador | `http://127.0.0.1:8791/mcp` |
| Docker Engine en Linux | `http://host.docker.internal:8791/mcp`, con el ajuste de abajo |

**Docker Engine en Linux:** el contenedor no llega a `127.0.0.1` del equipo. Haz que el servidor escuche en la IP del
puente de Docker, que solo ven el equipo y sus contenedores:

```bash
ip -4 addr show docker0     # suele ser 172.17.0.1
FILES_HOST=172.17.0.1 corepack pnpm start:files "$HOME/Documentos/SocialPilot"
```

Si tienes un cortafuegos (`ufw`), permite el puerto 8791 desde la red de Docker. No uses `FILES_HOST=0.0.0.0`: lo abre
a toda tu red y la contraseña viajaría sin cifrar.

Para probarlo, toca **Probar** en el conector y pídele al asistente "crea un archivo prueba.txt que diga hola": tiene
que aparecer en **Hoy** y crearse recién cuando lo apruebes.

## Papelera

Borrar y editar guardan la versión anterior en `~/.social-pilot-files/trash` (en Windows,
`C:\Users\TuUsuario\.social-pilot-files\trash`), no en la papelera del sistema. Pídele al asistente "recupera el archivo
que borré". No se vacía sola: si ocupa mucho, borra a mano las carpetas de adentro. El asistente no puede vaciarla.

## Qué tener en cuenta

- Lo que el asistente lee se envía al modelo de IA configurado en Ajustes. Elige carpetas sin contraseñas ni documentos
  que no quieras enviar.
- Busca y lee texto (UTF-8) de hasta 2 MB. No lee por dentro PDF, Word ni Excel; sí los encuentra por nombre y los
  puede borrar y recuperar.
- No borra, mueve ni renombra carpetas o archivos.
- No acepta el disco entero ni toda tu carpeta personal.
- Si en Ajustes cambias una herramienta a *La usa sola*, deja de pedirte aprobación.

## Variables

| Variable | Default | Para qué |
|----------|---------|----------|
| `FILES_PORT` | `8791` | Puerto |
| `FILES_HOST` | `127.0.0.1` | Dirección donde escucha |
| `FILES_TOKEN` | se genera | Contraseña propia, de 16 caracteres o más |
| `FILES_STATE_DIR` | `~/.social-pilot-files` | Contraseña y papelera; no puede estar dentro de una carpeta permitida |
| `FILES_ALLOWED_HOSTS` | vacío | Otros nombres aceptados en la cabecera `Host`, separados por comas |
