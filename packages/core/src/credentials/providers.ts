/**
 * Catálogo de credenciales que el usuario puede guardar desde el dashboard.
 * Cada campo indica si es secreto: los secretos se guardan cifrados y la API
 * solo los devuelve enmascarados.
 */
export type CredentialField = {
  key: string;
  label: string;
  secret: boolean;
  placeholder?: string;
  help?: string;
  /** `date`: fecha AAAA-MM-DD o ISO 8601; se valida al guardar. */
  type?: "date";
};

/** Fecha en que vence el token, para avisar antes de que una publicación falle. */
export const TOKEN_EXPIRY_FIELD = "tokenExpiresAt";

function expiryField(help: string): CredentialField {
  return { key: TOKEN_EXPIRY_FIELD, label: "Vence el token", secret: false, type: "date", placeholder: "2027-02-15", help };
}

export type NetworkId = "linkedin" | "facebook" | "instagram" | "whatsapp" | "tiktok" | "telegram" | "bluesky";

export type NetworkDefinition = {
  id: NetworkId;
  label: string;
  /** true si el backend ya publica en esta red con estas credenciales. */
  supported: boolean;
  api: string;
  fields: CredentialField[];
};

export const NETWORKS: NetworkDefinition[] = [
  {
    id: "linkedin",
    label: "LinkedIn",
    supported: true,
    api: "API oficial de LinkedIn (OAuth 2.0, scopes openid, profile y w_member_social)",
    fields: [
      { key: "clientId", label: "Client ID", secret: false, help: "De tu app en developer.linkedin.com" },
      { key: "clientSecret", label: "Client Secret", secret: true },
      { key: "accessToken", label: "Access token", secret: true, help: "Se completa solo al usar Conectar con LinkedIn" },
      { key: "refreshToken", label: "Refresh token", secret: true },
      { key: "authorUrn", label: "URN del autor", secret: false, placeholder: "urn:li:person:…", help: "Opcional: se obtiene del token" },
      expiryField("Se completa solo al usar Conectar con LinkedIn"),
      {
        key: "refreshTokenExpiresAt",
        label: "Vence el refresh token",
        secret: false,
        type: "date",
        help: "Se completa solo al conectar. Mientras no venza, el token de acceso se renueva solo",
      },
    ],
  },
  {
    id: "facebook",
    label: "Facebook",
    supported: true,
    api: "Meta Graph API (página de Facebook)",
    fields: [
      { key: "appId", label: "App ID", secret: false },
      { key: "appSecret", label: "App Secret", secret: true },
      { key: "pageId", label: "ID de la página", secret: false },
      { key: "pageAccessToken", label: "Token de la página", secret: true },
      expiryField("Opcional. Un token de página de larga duración no vence; uno de usuario dura unos 60 días"),
    ],
  },
  {
    id: "instagram",
    label: "Instagram",
    supported: true,
    api: "Instagram Graph API (cuenta profesional). La imagen se entrega por un enlace temporal: requiere PUBLIC_URL https",
    fields: [
      { key: "igUserId", label: "ID de usuario de Instagram", secret: false },
      { key: "accessToken", label: "Access token", secret: true },
      expiryField("Opcional. Un token de larga duración dura unos 60 días"),
    ],
  },
  {
    id: "whatsapp",
    label: "WhatsApp",
    supported: true,
    api: "WhatsApp Business Cloud API (oficial). Fuera de la ventana de 24 h, WhatsApp exige plantillas aprobadas",
    fields: [
      { key: "phoneNumberId", label: "Phone number ID", secret: false },
      { key: "businessAccountId", label: "Business account ID", secret: false, help: "Opcional: no se usa para enviar" },
      { key: "accessToken", label: "Access token", secret: true },
      expiryField("Opcional. El token de un usuario del sistema puede no vencer"),
    ],
  },
  {
    id: "tiktok",
    label: "TikTok",
    supported: true,
    api: "TikTok Content Posting API (Direct Post). Sin auditoría de TikTok, usa TIKTOK_PRIVACY=SELF_ONLY",
    fields: [
      { key: "clientKey", label: "Client key", secret: false },
      { key: "clientSecret", label: "Client secret", secret: true },
      { key: "accessToken", label: "Access token", secret: true },
      { key: "refreshToken", label: "Refresh token", secret: true },
      expiryField("Opcional. Fecha en que vence el refresh token (TikTok lo da al autorizar, unos 365 días)"),
    ],
  },
  {
    id: "telegram",
    label: "Telegram (canal)",
    supported: true,
    api: "Bot API de Telegram. El bot tiene que ser administrador del canal con permiso para publicar mensajes",
    fields: [
      { key: "channelId", label: "Canal", secret: false, placeholder: "@micanal", help: "@nombre si es público, o el id que empieza con -100 si es privado" },
      { key: "botToken", label: "Token del bot", secret: true, help: "Lo da @BotFather. Vacío, usa TELEGRAM_BOT_TOKEN del servidor" },
    ],
  },
  {
    id: "bluesky",
    label: "Bluesky",
    supported: true,
    api: "API abierta de Bluesky (protocolo AT). Gratis y sin revisión de app",
    fields: [
      { key: "handle", label: "Usuario", secret: false, placeholder: "ana.bsky.social" },
      { key: "appPassword", label: "Contraseña de aplicación", secret: true, help: "Se crea en Bluesky, en los ajustes de privacidad y seguridad. No uses la contraseña de tu cuenta" },
    ],
  },
];

export type LlmProviderId = "freellmapi" | "openai" | "anthropic" | "gemini" | "openrouter" | "custom";

export type LlmProviderDefinition = {
  id: LlmProviderId;
  label: string;
  defaultBaseUrl: string;
  /** Estilo de autenticación para probar la conexión. */
  auth: "bearer" | "anthropic" | "none-optional";
  keyRequired: boolean;
};

export const LLM_PROVIDERS: LlmProviderDefinition[] = [
  {
    id: "freellmapi",
    label: "FreeLLMAPI (local)",
    // Desde Docker el servicio se llama `freellmapi` (LLM_BASE_URL); fuera de
    // Docker, el host se alcanza como host.docker.internal.
    defaultBaseUrl: "http://host.docker.internal:3001/v1",
    // FreeLLMAPI exige el token unificado `freellmapi-…` que muestra su dashboard.
    auth: "bearer",
    keyRequired: true,
  },
  { id: "openai", label: "OpenAI", defaultBaseUrl: "https://api.openai.com/v1", auth: "bearer", keyRequired: true },
  { id: "anthropic", label: "Anthropic", defaultBaseUrl: "https://api.anthropic.com/v1", auth: "anthropic", keyRequired: true },
  {
    id: "gemini",
    label: "Google Gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    auth: "bearer",
    keyRequired: true,
  },
  { id: "openrouter", label: "OpenRouter", defaultBaseUrl: "https://openrouter.ai/api/v1", auth: "bearer", keyRequired: true },
  { id: "custom", label: "Otro compatible con OpenAI", defaultBaseUrl: "", auth: "none-optional", keyRequired: false },
];

export const LLM_FIELDS: CredentialField[] = [
  { key: "provider", label: "Proveedor", secret: false },
  { key: "baseUrl", label: "URL base", secret: false },
  { key: "model", label: "Modelo", secret: false },
  { key: "apiKey", label: "API key", secret: true },
];

export function networkDefinition(id: string): NetworkDefinition | undefined {
  return NETWORKS.find((n) => n.id === id);
}
