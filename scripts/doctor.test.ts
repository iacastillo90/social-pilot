import { describe, expect, it } from "vitest";

import { diagnose, render } from "./doctor-lib.js";

const LONG = "x".repeat(40);
const levels = (env: Record<string, string>) => diagnose(env).map((f) => `${f.level} ${f.area}`);

describe("pnpm doctor", () => {
  it("nunca muestra un valor", () => {
    const env = { SOCIAL_PILOT_SECRET_KEY: "s3creto-muy-largo-y-unico-1234567890", TELEGRAM_BOT_TOKEN: "123:abc", WHATSAPP_ACCESS_TOKEN: "EAAG-token-de-prueba" };
    const text = render(diagnose(env));
    for (const value of Object.values(env)) expect(text).not.toContain(value);
  });

  it("en producción exige los tokens de acceso", () => {
    const out = diagnose({ NODE_ENV: "production" });
    expect(out.filter((f) => f.level === "error").map((f) => f.area)).toEqual(expect.arrayContaining(["Base", "Panel", "Voz"]));
    expect(diagnose({ NODE_ENV: "production", SOCIAL_PILOT_SECRET_KEY: LONG, DASHBOARD_TOKEN: LONG, VOICE_AUTH_TOKEN: LONG }).some((f) => f.level === "error")).toBe(false);
  });

  it("avisa de un token corto", () => {
    expect(levels({ DASHBOARD_TOKEN: "corto" })).toContain("aviso Panel");
  });

  it("marca las variables que van juntas y los formatos", () => {
    expect(levels({ FACEBOOK_PAGE_ID: "1" })).toContain("error Facebook");
    expect(levels({ TELEGRAM_BOT_TOKEN: `123456:${"A".repeat(35)}`, TELEGRAM_ALLOWED_CHAT_IDS: "1,2" })).toContain("error Telegram");
    expect(levels({ BLUESKY_HANDLE: "ana.bsky.social" })).toContain("error Bluesky");
    expect(levels({ BLUESKY_HANDLE: "ana.bsky.social", BLUESKY_APP_PASSWORD: "miclave" })).toContain("aviso Bluesky");
    expect(levels({ TELEGRAM_BOT_TOKEN: "no-es-un-token" })).toContain("error Telegram");
    expect(levels({ TELEGRAM_BOT_TOKEN: `123456:${"A".repeat(35)}`, TELEGRAM_CHANNEL_ID: "12345" })).toContain("error Telegram");
    expect(levels({ TELEGRAM_BOT_TOKEN: `123456:${"A".repeat(35)}`, TELEGRAM_CHANNEL_ID: "@micanal" })).not.toContain("error Telegram");
    expect(levels({ INSTAGRAM_USER_ID: "1", INSTAGRAM_ACCESS_TOKEN: "t", PUBLIC_URL: "http://x" })).toContain("error Instagram");
    expect(levels({ VOICE_BIND: "0.0.0.0" })).toContain("error Voz");
    expect(levels({ TIKTOK_ACCESS_TOKEN: "t", TIKTOK_PRIVACY: "TODOS" })).toContain("error TikTok");
    expect(levels({ EMAIL_IMAP_HOST: "imap.example.com" })).toContain("error Correo");
    expect(levels({ CALDAV_URL: "https://dav.example.com/" })).toContain("error Calendario");
    expect(levels({ ASSISTANT_DIALECT: "klingon" })).toContain("aviso Asistente");
    expect(levels({ TTS_ENGINE: "speech-server" })).toContain("error Voz");
    expect(levels({ TTS_ENGINE: "kokoro" })).toContain("error Voz");
    expect(levels({ TTS_ENGINE: "kokoro", TTS_MODEL_DIR: "/modelos/kokoro", TTS_VOICE: "af_heart" })).toContain("error Voz");
    expect(levels({ TTS_ENGINE: "kokoro", TTS_MODEL_DIR: "/modelos/kokoro", TTS_VOICE: "em_alex" })).not.toContain("error Voz");
    expect(levels({ TTS_ENGINE: "festival" })).toContain("aviso Voz");
    expect(levels({ STT_ENGINE: "vosk" })).toContain("error Voz");
    expect(levels({ STT_ENGINE: "parakeet" })).toContain("error Voz");
    expect(levels({ STT_ENGINE: "parakeet", STT_MODEL_DIR: "/modelos/parakeet" })).not.toContain("error Voz");
    expect(levels({ NODE_ENV: "production", EMAIL_ALLOW_INSECURE: "true" })).toContain("error Correo");
  });
});
