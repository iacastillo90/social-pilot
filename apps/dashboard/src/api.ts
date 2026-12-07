export type ActionStatus = "pending" | "approved" | "rejected" | "executing" | "executed" | "failed" | "expired";
export type ActionType = "publish_post" | "message_reply" | "profile_update";

export type PostPayload = { text: string; visibility: "PUBLIC" | "CONNECTIONS" };

export type Action = {
  id: string;
  type: ActionType;
  payload: PostPayload;
  payloadHash: string;
  status: ActionStatus;
  createdAt: string;
  expiresAt: string;
  approvedAt?: string;
  approvedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  executedAt?: string;
  result?: { postUrn?: string } | null;
  error?: string;
};

export type AuditEvent = {
  timestamp: string;
  actionId: string;
  actionType: ActionType;
  outcome: string;
  detail?: string;
};

export type Quota = {
  date: string;
  timezone: string;
  limits: Record<ActionType, number>;
  used: Record<ActionType, number>;
  remaining: Record<ActionType, number>;
};

export type Draft =
  | { id: string; kind: "message_reply"; createdAt: string; threadId: string; input: string; tone?: string; draft: string }
  | {
      id: string;
      kind: "profile_update";
      createdAt: string;
      section: "headline" | "about" | "experience";
      proposedText: string;
      rationale?: string;
      draft: string;
    };

export type Overview = {
  counts: Partial<Record<ActionStatus, number>>;
  quota: Quota;
  publishingEnabled: boolean;
  conversations: number;
  profileChanges: number;
  recentAudit: AuditEvent[];
};

export type AppConfig = {
  timezone: string;
  actionTtlMinutes: number;
  publishingEnabled: boolean;
  authRequired: boolean;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const TOKEN_KEY = "social-pilot.token";

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) ?? "";
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`/api${path}`, { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? `Error ${res.status}`);
  }
  return data as T;
}

export const api = {
  config: () => request<AppConfig>("/config"),
  overview: () => request<Overview>("/overview"),
  actions: (status?: ActionStatus) =>
    request<{ actions: Action[] }>(`/actions${status ? `?status=${status}` : ""}`).then((r) => r.actions),
  audit: () => request<{ events: AuditEvent[] }>("/audit").then((r) => r.events),
  quota: () => request<Quota>("/quota"),
  drafts: (kind: Draft["kind"]) => request<{ drafts: Draft[] }>(`/drafts?kind=${kind}`).then((r) => r.drafts),
  createPost: (payload: PostPayload) => request<Action>("/posts", { method: "POST", body: JSON.stringify(payload) }),
  approve: (a: Action, reviewer?: string) =>
    request<Action>(`/actions/${a.id}/approve`, {
      method: "POST",
      body: JSON.stringify({ payloadHash: a.payloadHash, ...(reviewer ? { reviewer } : {}) }),
    }),
  reject: (a: Action, reviewer?: string) =>
    request<Action>(`/actions/${a.id}/reject`, {
      method: "POST",
      body: JSON.stringify({ payloadHash: a.payloadHash, ...(reviewer ? { reviewer } : {}) }),
    }),
  execute: (a: Action) => request<Action>(`/actions/${a.id}/execute`, { method: "POST", body: "{}" }),
};

/* ---------- Configuración y credenciales ---------- */

export type MaskedField = { set: boolean; value?: string; masked?: string };

export type CredentialField = { key: string; label: string; secret: boolean; placeholder?: string; help?: string };

export type NetworkDefinition = {
  id: string;
  label: string;
  supported: boolean;
  api: string;
  fields: CredentialField[];
};

export type LlmProvider = {
  id: string;
  label: string;
  defaultBaseUrl: string;
  keyRequired: boolean;
};

export type Settings = {
  credentials: {
    llm: Record<string, MaskedField>;
    networks: Record<string, Record<string, MaskedField>>;
    updatedAt?: string;
  };
  networks: NetworkDefinition[];
  llmProviders: LlmProvider[];
  linkedinRedirectUri: string;
  encryption: "env-key" | "file-key";
};

export type Patch = Record<string, string | null>;

export const settingsApi = {
  get: () => request<Settings>("/settings"),
  saveLlm: (patch: Patch) => request<Settings>("/settings/llm", { method: "PUT", body: JSON.stringify(patch) }),
  saveNetwork: (id: string, patch: Patch) =>
    request<Settings>(`/settings/networks/${id}`, { method: "PUT", body: JSON.stringify(patch) }),
  testLlm: () =>
    request<{ ok: boolean; models: string[]; modelFound: boolean | null }>("/settings/llm/test", {
      method: "POST",
      body: "{}",
    }),
  testNetwork: (id: string) =>
    request<{ ok: boolean; name: string | null; authorUrn: string }>(`/settings/networks/${id}/test`, {
      method: "POST",
      body: "{}",
    }),
  startLinkedin: () => request<{ url: string }>("/oauth/linkedin/start", { method: "POST", body: "{}" }),
};
