/**
 * Revisión de la configuración (`corepack pnpm doctor`). Solo mira variables de
 * entorno: no conecta con nada, no envía nada y nunca muestra un valor, ni en
 * parte. Dice qué falta, qué está mal formado y qué es débil.
 */

import { isTelegramChannelId } from "../packages/adapters/src/networks/telegram.js";

export type Level = "ok" | "aviso" | "error";
export type Finding = { level: Level; area: string; text: string };

type Env = Record<string, string | undefined>;

const set = (env: Env, name: string) => Boolean(env[name]?.trim());
const MIN_SECRET = 24;

function secret(env: Env, out: Finding[], area: string, name: string, required: boolean): void {
  const value = env[name]?.trim();
  if (!value) {
    if (required) out.push({ level: "error", area, text: `Falta ${name}.` });
    return;
  }
  if (value.length < MIN_SECRET) out.push({ level: "aviso", area, text: `${name} tiene menos de ${MIN_SECRET} caracteres: conviene uno más largo y al azar.` });
  else out.push({ level: "ok", area, text: `${name} definida.` });
}

/** Variables que van de a pares (o grupos): una sola es un error de configuración. */
function together(env: Env, out: Finding[], area: string, names: string[], optional: string[] = []): boolean {
  const present = names.filter((n) => set(env, n));
  if (present.length === 0) {
    out.push({ level: "ok", area, text: `Sin configurar (opcional): ${[...names, ...optional].join(", ")}.` });
    return false;
  }
  const missing = names.filter((n) => !set(env, n));
  if (missing.length) out.push({ level: "error", area, text: `Están ${present.join(", ")} pero falta ${missing.join(", ")}.` });
  else out.push({ level: "ok", area, text: `Configurado (${names.join(", ")}).` });
  return missing.length === 0;
}

const NUMERIC_LIST = /^\s*-?\d+(\s*,\s*-?\d+)*\s*$/;

export function diagnose(env: Env): Finding[] {
  const out: Finding[] = [];
  const production = env.NODE_ENV === "production";

  secret(env, out, "Base", "SOCIAL_PILOT_SECRET_KEY", production);
  if (!production && !set(env, "SOCIAL_PILOT_SECRET_KEY")) {
    out.push({ level: "aviso", area: "Base", text: "Sin SOCIAL_PILOT_SECRET_KEY las credenciales guardadas desde el panel no se pueden cifrar." });
  }
  secret(env, out, "Panel", "DASHBOARD_TOKEN", production);
  secret(env, out, "MCP por HTTP", "MCP_HTTP_TOKEN", production && set(env, "MCP_HTTP_PORT"));
  secret(env, out, "Voz", "VOICE_AUTH_TOKEN", production);
  if (env.VOICE_BIND && env.VOICE_BIND !== "127.0.0.1" && !set(env, "VOICE_AUTH_TOKEN")) {
    out.push({ level: "error", area: "Voz", text: "La voz escucha fuera de 127.0.0.1 sin VOICE_AUTH_TOKEN." });
  }
  if (env.PUBLIC_URL && !/^https:\/\//.test(env.PUBLIC_URL)) {
    out.push({ level: production ? "error" : "aviso", area: "Base", text: "PUBLIC_URL no es https: Instagram no puede bajar las imágenes y el panel viaja sin cifrar." });
  }

  const linkedin = set(env, "LINKEDIN_ACCESS_TOKEN") || set(env, "ACCESS_TOKEN");
  out.push({ level: "ok", area: "LinkedIn", text: linkedin ? "Token definido (también puede venir del panel)." : "Sin token en el entorno (puede estar guardado desde el panel)." });
  if (set(env, "LINKEDIN_REFRESH_TOKEN")) together(env, out, "LinkedIn (renovación)", ["LINKEDIN_REFRESH_TOKEN", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"]);
  together(env, out, "Bluesky", ["BLUESKY_HANDLE", "BLUESKY_APP_PASSWORD"]);
  if (set(env, "BLUESKY_APP_PASSWORD") && !/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i.test(env.BLUESKY_APP_PASSWORD!.trim())) {
    out.push({ level: "aviso", area: "Bluesky", text: "BLUESKY_APP_PASSWORD no parece una contraseña de aplicación (xxxx-xxxx-xxxx-xxxx). No uses la de tu cuenta." });
  }
  together(env, out, "Facebook", ["FACEBOOK_PAGE_ID", "FACEBOOK_PAGE_ACCESS_TOKEN"]);
  if (together(env, out, "Instagram", ["INSTAGRAM_USER_ID", "INSTAGRAM_ACCESS_TOKEN"]) && !/^https:\/\//.test(env.PUBLIC_URL ?? "")) {
    out.push({ level: "error", area: "Instagram", text: "Instagram necesita PUBLIC_URL https alcanzable desde internet." });
  }
  together(env, out, "TikTok", ["TIKTOK_ACCESS_TOKEN"], ["TIKTOK_REFRESH_TOKEN", "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"]);
  if (set(env, "TIKTOK_PRIVACY") && !["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"].includes(env.TIKTOK_PRIVACY!)) {
    out.push({ level: "error", area: "TikTok", text: "TIKTOK_PRIVACY no es uno de los valores aceptados." });
  }
  together(env, out, "WhatsApp", ["WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_ACCESS_TOKEN"]);

  if (set(env, "TELEGRAM_BOT_TOKEN")) {
    if (!/^\d+:[\w-]{30,}$/.test(env.TELEGRAM_BOT_TOKEN!.trim())) out.push({ level: "error", area: "Telegram", text: "TELEGRAM_BOT_TOKEN no tiene la forma <número>:<clave> que da @BotFather." });
    else out.push({ level: "ok", area: "Telegram", text: "Token con la forma correcta." });
    const chats = set(env, "TELEGRAM_ALLOWED_CHAT_IDS");
    const users = set(env, "TELEGRAM_ALLOWED_USER_IDS");
    if (chats !== users) out.push({ level: "error", area: "Telegram", text: "TELEGRAM_ALLOWED_CHAT_IDS y TELEGRAM_ALLOWED_USER_IDS van juntas." });
    for (const name of ["TELEGRAM_ALLOWED_CHAT_IDS", "TELEGRAM_ALLOWED_USER_IDS"]) {
      if (set(env, name) && !NUMERIC_LIST.test(env[name]!)) out.push({ level: "error", area: "Telegram", text: `${name} debe ser una lista de números separados por comas.` });
    }
  } else if (set(env, "TELEGRAM_ALLOWED_CHAT_IDS") || set(env, "TELEGRAM_ALLOWED_USER_IDS")) {
    out.push({ level: "error", area: "Telegram", text: "Hay listas de Telegram pero falta TELEGRAM_BOT_TOKEN." });
  }
  if (set(env, "TELEGRAM_CHANNEL_ID")) {
    if (!isTelegramChannelId(env.TELEGRAM_CHANNEL_ID!.trim())) out.push({ level: "error", area: "Telegram", text: "TELEGRAM_CHANNEL_ID va como @nombre o como id -100…" });
    else if (!set(env, "TELEGRAM_BOT_TOKEN")) out.push({ level: "aviso", area: "Telegram", text: "Hay un canal pero no TELEGRAM_BOT_TOKEN: solo publica si el token está guardado en el panel." });
  }

  if (set(env, "WEB_SEARCH_URL") && !/^https?:\/\//.test(env.WEB_SEARCH_URL!)) out.push({ level: "error", area: "Búsqueda web", text: "WEB_SEARCH_URL no es una URL." });
  together(env, out, "MinIO", ["MINIO_ENDPOINT", "MINIO_ACCESS_KEY", "MINIO_SECRET_KEY"]);
  together(env, out, "Correo", ["EMAIL_IMAP_HOST", "EMAIL_SMTP_HOST", "EMAIL_USER", "EMAIL_PASSWORD"], ["EMAIL_FROM"]);
  together(env, out, "Calendario", ["CALDAV_URL", "CALDAV_USER", "CALDAV_PASSWORD"], ["CALDAV_CALENDARS"]);
  const engine = env.TTS_ENGINE?.trim().toLowerCase();
  if (engine && engine !== "piper" && engine !== "speech-server" && engine !== "kokoro") {
    out.push({ level: "aviso", area: "Voz", text: "TTS_ENGINE solo acepta piper, kokoro o speech-server: queda Piper." });
  } else if (engine === "speech-server" && (!env.TTS_URL?.trim() || !env.TTS_VOICE?.trim())) {
    out.push({ level: "error", area: "Voz", text: "TTS_ENGINE=speech-server necesita TTS_URL y TTS_VOICE; si faltan, sigue Piper." });
  } else if (engine === "kokoro") {
    // Mismas reglas que loadVoiceConfig: con un valor inválido la voz no arranca.
    const voice = env.TTS_VOICE?.trim();
    if (!env.TTS_MODEL_DIR?.trim()) {
      out.push({ level: "error", area: "Voz", text: "TTS_ENGINE=kokoro necesita TTS_MODEL_DIR con la carpeta del modelo." });
    } else if (voice && !["ef_dora", "em_alex", "em_santa"].includes(voice)) {
      out.push({ level: "error", area: "Voz", text: "TTS_VOICE con Kokoro acepta las voces en español ef_dora, em_alex o em_santa." });
    }
  }
  // Mismas reglas que loadVoiceConfig: con un valor inválido la voz no arranca.
  const stt = env.STT_ENGINE?.trim();
  if (stt && stt !== "whisper-cpp" && stt !== "parakeet") {
    out.push({ level: "error", area: "Voz", text: "STT_ENGINE solo acepta whisper-cpp o parakeet: la voz no arranca." });
  } else if (stt === "parakeet" && !env.STT_MODEL_DIR?.trim()) {
    out.push({ level: "error", area: "Voz", text: "STT_ENGINE=parakeet necesita STT_MODEL_DIR con la carpeta del modelo." });
  }
  const dialect = env.ASSISTANT_DIALECT?.trim().toLowerCase();
  if (dialect && dialect !== "neutro" && dialect !== "rioplatense") {
    out.push({ level: "aviso", area: "Asistente", text: "ASSISTANT_DIALECT solo acepta neutro o rioplatense: queda en neutro." });
  }
  if (env.EMAIL_ALLOW_INSECURE === "true") {
    out.push({ level: production ? "error" : "aviso", area: "Correo", text: "EMAIL_ALLOW_INSECURE manda la contraseña sin cifrar: solo para GreenMail local." });
  }
  return out;
}

export function render(findings: Finding[]): string {
  const icon: Record<Level, string> = { ok: "✓", aviso: "!", error: "✗" };
  const lines = findings.map((f) => `${icon[f.level]} ${f.area}: ${f.text}`);
  const errors = findings.filter((f) => f.level === "error").length;
  const warnings = findings.filter((f) => f.level === "aviso").length;
  lines.push("", errors ? `${errors} error(es) y ${warnings} aviso(s).` : `Sin errores; ${warnings} aviso(s).`, "No se conectó con ningún servicio ni se mostró ningún valor.");
  return lines.join("\n");
}
