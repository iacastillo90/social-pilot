import crypto from "node:crypto";

import { z } from "zod";

import {
  LLM_PROVIDERS,
  NETWORKS,
  networkDefinition,
  type CredentialPatch,
  type CredentialsStore,
  type NetworkId,
} from "@social-pilot/core";

export type SettingsDeps = {
  credentials: CredentialsStore;
  /** URL pública del dashboard, para el redirect de OAuth. */
  publicUrl: string;
  fetchFn?: typeof fetch;
  linkedinAuthUrl?: string;
  linkedinTokenUrl?: string;
  linkedinApiUrl?: string;
};

export class SettingsError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const patchValue = z.union([z.string().max(4000), z.null()]).optional();
const llmPatchSchema = z
  .object({
    provider: z.enum(LLM_PROVIDERS.map((p) => p.id) as [string, ...string[]]).nullable().optional(),
    baseUrl: z
      .union([z.string().url().max(500).refine((u) => /^https?:\/\//.test(u), "Use http or https"), z.literal(""), z.null()])
      .optional(),
    model: patchValue,
    apiKey: patchValue,
  })
  .strict();

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const LINKEDIN_SCOPES = "openid profile w_member_social";

/** Rutas de configuración y credenciales. Nunca devuelven un secreto completo. */
export function createSettings(deps: SettingsDeps) {
  const fetchImpl = deps.fetchFn ?? globalThis.fetch;
  const authUrl = deps.linkedinAuthUrl ?? "https://www.linkedin.com/oauth/v2/authorization";
  const tokenUrl = deps.linkedinTokenUrl ?? "https://www.linkedin.com/oauth/v2/accessToken";
  const apiUrl = (deps.linkedinApiUrl ?? "https://api.linkedin.com").replace(/\/+$/, "");
  const redirectUri = `${deps.publicUrl.replace(/\/+$/, "")}/api/oauth/linkedin/callback`;
  const pendingStates = new Map<string, number>();

  async function view() {
    return {
      credentials: await deps.credentials.readMasked(),
      networks: NETWORKS,
      llmProviders: LLM_PROVIDERS,
      linkedinRedirectUri: redirectUri,
      encryption: process.env.SOCIAL_PILOT_SECRET_KEY ? "env-key" : "file-key",
    };
  }

  async function updateLlm(body: unknown) {
    const patch = llmPatchSchema.parse(body) as CredentialPatch;
    await deps.credentials.updateLlm(patch);
    return view();
  }

  async function updateNetwork(id: string, body: unknown) {
    const definition = networkDefinition(id);
    if (!definition) throw new SettingsError(404, `Red desconocida: ${id}`);
    const shape = Object.fromEntries(definition.fields.map((f) => [f.key, patchValue]));
    const patch = z.object(shape).strict().parse(body) as CredentialPatch;
    await deps.credentials.updateNetwork(definition.id, patch);
    return view();
  }

  async function testLlm() {
    const llm = (await deps.credentials.read()).llm;
    const provider = LLM_PROVIDERS.find((p) => p.id === llm.provider);
    const baseUrl = (llm.baseUrl || provider?.defaultBaseUrl || "").replace(/\/+$/, "");
    if (!baseUrl) throw new SettingsError(400, "Primero define la URL base.");
    if (provider?.keyRequired && !llm.apiKey) throw new SettingsError(400, "Este proveedor necesita una API key.");

    const headers: Record<string, string> = { Accept: "application/json" };
    if (llm.apiKey) {
      if (provider?.auth === "anthropic") {
        headers["x-api-key"] = llm.apiKey;
        headers["anthropic-version"] = "2023-06-01";
      } else {
        headers.Authorization = `Bearer ${llm.apiKey}`;
      }
    }

    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(10_000) });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new SettingsError(502, `No se pudo conectar con ${baseUrl}: ${reason}`);
    }
    if (!res.ok) {
      throw new SettingsError(502, `El proveedor respondió ${res.status}. Revisa la API key y la URL base.`);
    }
    const data = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] };
    const models = (data.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
    return { ok: true, models: models.slice(0, 50), modelFound: llm.model ? models.includes(llm.model) : null };
  }

  async function fetchUserinfo(accessToken: string): Promise<{ sub: string; name?: string }> {
    const res = await fetchImpl(`${apiUrl}/v2/userinfo`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new SettingsError(502, `LinkedIn respondió ${res.status}. El token puede estar vencido o no tener los scopes openid y profile.`);
    const data = (await res.json().catch(() => ({}))) as { sub?: unknown; name?: unknown };
    if (typeof data.sub !== "string") throw new SettingsError(502, "LinkedIn no devolvió el identificador del usuario.");
    return { sub: data.sub, ...(typeof data.name === "string" ? { name: data.name } : {}) };
  }

  async function testNetwork(id: string) {
    if (id !== "linkedin") throw new SettingsError(400, `Todavía no se puede probar ${id}.`);
    const stored = (await deps.credentials.read()).networks.linkedin ?? {};
    if (!stored.accessToken) throw new SettingsError(400, "Aún no hay token de LinkedIn. Usa Conectar con LinkedIn primero.");
    const info = await fetchUserinfo(stored.accessToken);
    return { ok: true, name: info.name ?? null, authorUrn: `urn:li:person:${info.sub}` };
  }

  async function startLinkedinOAuth() {
    const stored = (await deps.credentials.read()).networks.linkedin ?? {};
    if (!stored.clientId || !stored.clientSecret) {
      throw new SettingsError(400, "Guarda primero el Client ID y el Client Secret de tu app de LinkedIn.");
    }
    const now = Date.now();
    for (const [state, created] of pendingStates) {
      if (now - created > OAUTH_STATE_TTL_MS) pendingStates.delete(state);
    }
    const state = crypto.randomBytes(24).toString("base64url");
    pendingStates.set(state, now);
    const params = new URLSearchParams({
      response_type: "code",
      client_id: stored.clientId,
      redirect_uri: redirectUri,
      state,
      scope: LINKEDIN_SCOPES,
    });
    return { url: `${authUrl}?${params.toString()}` };
  }

  /** Devuelve la URL del dashboard a la que redirigir tras el callback. */
  async function finishLinkedinOAuth(url: URL): Promise<string> {
    const back = (result: string) => `${deps.publicUrl.replace(/\/+$/, "")}/#/ajustes/conexiones?linkedin=${result}`;
    const state = url.searchParams.get("state") ?? "";
    const created = pendingStates.get(state);
    pendingStates.delete(state);
    if (!created || Date.now() - created > OAUTH_STATE_TTL_MS) return back("estado-invalido");
    if (url.searchParams.get("error")) return back("cancelado");
    const code = url.searchParams.get("code");
    if (!code) return back("sin-codigo");

    const stored = (await deps.credentials.read()).networks.linkedin ?? {};
    if (!stored.clientId || !stored.clientSecret) return back("sin-app");

    try {
      const res = await fetchImpl(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: stored.clientId,
          client_secret: stored.clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return back("error-token");
      const data = (await res.json()) as { access_token?: string; refresh_token?: string };
      if (!data.access_token) return back("error-token");

      let authorUrn: string | null = null;
      try {
        authorUrn = `urn:li:person:${(await fetchUserinfo(data.access_token)).sub}`;
      } catch {
        authorUrn = null;
      }
      await deps.credentials.updateNetwork("linkedin" as NetworkId, {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? null,
        ...(authorUrn ? { authorUrn } : {}),
      });
      return back("ok");
    } catch {
      return back("error-token");
    }
  }

  return { view, updateLlm, updateNetwork, testLlm, testNetwork, startLinkedinOAuth, finishLinkedinOAuth };
}
