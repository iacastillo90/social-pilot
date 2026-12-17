/** Error de una API de red social: el mensaje nunca incluye el token. */
export class NetworkApiError extends Error {
  constructor(
    readonly network: string,
    readonly status: number,
    readonly detail: string,
    /** Código de error de la red, si lo da (por ejemplo, los de WhatsApp). */
    readonly code?: number | string,
  ) {
    super(`${network} API error (${status}): ${detail}`);
    this.name = "NetworkApiError";
  }
}

/** Extrae un mensaje legible de una respuesta de error sin volcar el cuerpo entero. */
export async function errorDetail(res: Response): Promise<string> {
  return (await errorInfo(res)).detail;
}

/** Mensaje legible y código de error de una respuesta fallida. */
export async function errorInfo(res: Response): Promise<{ detail: string; code?: number | string }> {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: { message?: string; code?: string | number } | string; message?: string };
    if (typeof body.error === "object" && body.error?.message) {
      return { detail: body.error.message, ...(body.error.code !== undefined ? { code: body.error.code } : {}) };
    }
    if (typeof body.error === "string") return { detail: body.error };
    if (body.message) return { detail: body.message };
  } catch {
    // no era JSON
  }
  return { detail: text.slice(0, 300) || res.statusText };
}

export async function postJson<T>(
  network: string,
  fetchFn: typeof fetch,
  url: string,
  body: unknown,
  token: string,
): Promise<T> {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const { detail, code } = await errorInfo(res);
    throw new NetworkApiError(network, res.status, detail, code);
  }
  return (await res.json()) as T;
}
