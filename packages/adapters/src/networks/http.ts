import { UncertainResultError } from "@social-pilot/core";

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

/** Fallas de red en las que el pedido seguro no llegó: no hubo conexión. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

/**
 * El paso que publica de verdad. Si se corta después de salir, o la red contesta un
 * error 5xx, no se sabe si publicó: lanza `UncertainResultError` para que nadie lo
 * repita solo. Un 4xx sí es un rechazo, y se devuelve para que lo explique cada red.
 */
export async function sendFinal(network: string, send: () => Promise<Response>): Promise<Response> {
  let res: Response;
  try {
    res = await send();
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code && NOT_SENT.has(code)) throw new Error(`No se pudo conectar con ${network} (${code})`, { cause: error });
    throw new UncertainResultError(`Resultado incierto: ${network} no respondió (${error instanceof Error ? error.message : String(error)})`, { cause: error });
  }
  if (res.status >= 500 || res.status === 408) {
    throw new UncertainResultError(`Resultado incierto: ${network} API error (${res.status}): ${await errorDetail(res)}`);
  }
  return res;
}

/** Id de lo publicado. La red ya dijo que sí: si no se puede leer, el resultado es incierto. */
export async function readFinal<T>(network: string, res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (error) {
    throw new UncertainResultError(`Resultado incierto: ${network} aceptó el pedido, pero no se pudo leer su respuesta`, { cause: error });
  }
}

/** Como `postJson`, para el paso que publica. */
export async function postJsonFinal<T>(network: string, fetchFn: typeof fetch, url: string, body: unknown, token: string): Promise<T> {
  const res = await sendFinal(network, () =>
    fetchFn(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify(body),
    }),
  );
  if (!res.ok) {
    const { detail, code } = await errorInfo(res);
    throw new NetworkApiError(network, res.status, detail, code);
  }
  return readFinal<T>(network, res);
}
