/** Error de una API de red social: el mensaje nunca incluye el token. */
export class NetworkApiError extends Error {
  constructor(
    readonly network: string,
    readonly status: number,
    detail: string,
  ) {
    super(`${network} API error (${status}): ${detail}`);
    this.name = "NetworkApiError";
  }
}

/** Extrae un mensaje legible de una respuesta de error sin volcar el cuerpo entero. */
export async function errorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: { message?: string; code?: string | number } | string; message?: string };
    if (typeof body.error === "object" && body.error?.message) return body.error.message;
    if (typeof body.error === "string") return body.error;
    if (body.message) return body.message;
  } catch {
    // no era JSON
  }
  return text.slice(0, 300) || res.statusText;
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
  if (!res.ok) throw new NetworkApiError(network, res.status, await errorDetail(res));
  return (await res.json()) as T;
}
