import { tokenStatuses, tokenWarning, type CredentialsStore, type TokenStatus } from "@social-pilot/core";

export type TokenExpiryDeps = {
  credentials: Pick<CredentialsStore, "read">;
  /** Deja un aviso; con la misma clave no se repite. */
  notify: (title: string, key: string) => Promise<unknown>;
  now?: () => Date;
  /** Cada cuánto se revisa como máximo. Por defecto, una hora. */
  intervalMs?: number;
};

/** Clave del aviso: uno a los 7 días, otro el último día y otro al vencer, por cada fecha. */
export function warningKey(status: TokenStatus): string {
  const stage = status.state === "expired" ? "expired" : status.daysLeft <= 1 ? "last-day" : "soon";
  return `token:${status.network}:${stage}:${status.expiresAt.slice(0, 10)}`;
}

/**
 * Revisa cuándo vencen los tokens de las redes conectadas y deja un aviso en el
 * panel y la voz antes de que una publicación falle por eso. Pensado para el
 * ciclo periódico de la API: corre como mucho una vez por `intervalMs`.
 */
export function createTokenExpiryCheck(deps: TokenExpiryDeps) {
  const now = deps.now ?? (() => new Date());
  const intervalMs = deps.intervalMs ?? 3_600_000;
  let lastRun = Number.NEGATIVE_INFINITY;

  return async function check(): Promise<TokenStatus[]> {
    const at = now();
    if (at.getTime() - lastRun < intervalMs) return [];
    lastRun = at.getTime();

    const { networks } = await deps.credentials.read();
    const warned: TokenStatus[] = [];
    for (const status of tokenStatuses(networks, at)) {
      const text = tokenWarning(status);
      if (!text) continue;
      if (await deps.notify(text, warningKey(status))) warned.push(status);
    }
    return warned;
  };
}
