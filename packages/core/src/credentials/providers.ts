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
};

export type NetworkId = "linkedin" | "facebook" | "instagram" | "whatsapp" | "tiktok";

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
