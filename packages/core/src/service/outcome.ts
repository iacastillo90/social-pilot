import type { DecisionOrigin, PendingAction } from "../approvals/index.js";
import { networkOf, type SocialNetwork } from "../types.js";

const NETWORK_NAMES: Record<SocialNetwork, string> = {
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  telegram: "Telegram",
  bluesky: "Bluesky",
  whatsapp: "WhatsApp",
};

const REASON_MAX = 200;

/** Errores propios, que están en inglés porque también los lee el agente por MCP. */
const REASONS: [RegExp, string][] = [
  [/No adapter configured/i, "falta conectarla en Ajustes"],
  [/quota (reached|limit)/i, "se alcanzó el límite diario"],
  [/has expired/i, "venció antes de salir"],
  [/request is too old/i, "el servidor no estaba disponible cuando la aprobaste"],
  [/hash does not match/i, "el contenido cambió después de aprobarla"],
];

function reasonOf(error: string | undefined): string {
  if (!error) return "no hay más detalle";
  for (const [pattern, text] of REASONS) if (pattern.test(error)) return text;
  const clean = error.replace(/\s+/g, " ").trim().replace(/\.+$/, "");
  return clean.length > REASON_MAX ? `${clean.slice(0, REASON_MAX - 1).trimEnd()}…` : clean;
}

export type ActionOutcome = { status: "executed" | "failed" | "uncertain" | "not_started"; text: string };

/**
 * Cómo terminó una acción que se aprobó para ejecutar, dicho a la persona. Null si
 * todavía no terminó o si nadie pidió ejecutarla al aprobar.
 */
export function describeOutcome(action: PendingAction): ActionOutcome | null {
  if (!action.requestedFrom) return null;
  const connector = action.type === "connector_call";
  const where = connector
    ? ((action.payload as { connectorName?: string }).connectorName ?? "el conector")
    : NETWORK_NAMES[networkOf(action)];
  if (action.status === "executed" && !connector && networkOf(action) === "tiktok" && action.delivery?.state !== "published") {
    // El adaptador termina al subir el archivo: TikTok lo procesa después y puede rechazarlo.
    if (action.delivery?.state === "unknown") {
      return { status: "executed", text: "El video se subió a TikTok, pero TikTok no confirmó si lo publicó. Revísalo en la app." };
    }
    return { status: "executed", text: "Listo: el video se subió a TikTok, que todavía tiene que procesarlo." };
  }
  if (action.status === "executed") return { status: "executed", text: connector ? `Listo: se ejecutó en ${where}.` : `Listo: se publicó en ${where}.` };
  if (action.status === "failed" && action.uncertain) {
    return {
      status: "uncertain",
      text: `No sé si salió en ${where}: se cortó antes de tener respuesta. Hay que revisar en ${where} antes de pedirla de nuevo; no la voy a reintentar.`,
    };
  }
  if (action.status === "failed") return { status: "failed", text: `No ${connector ? "se ejecutó" : "se publicó"} en ${where}: ${reasonOf(action.error)}.` };
  if (action.status === "approved" && !action.executeRequestedAt && action.error) {
    return { status: "not_started", text: `Quedó aprobada, pero no salió en ${where}: ${reasonOf(action.error)}.` };
  }
  return null;
}

/** Un resultado viejo ya no se cuenta solo: está en el panel. */
const REPORT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Resultados que falta contarle a la persona en el canal donde aprobó, del más viejo al más nuevo. */
export function unreportedOutcomes(
  actions: readonly PendingAction[],
  channel: DecisionOrigin["channel"],
  now = new Date(),
): { action: PendingAction; outcome: ActionOutcome }[] {
  return actions
    .filter(
      (a) =>
        a.requestedFrom?.channel === channel &&
        !a.outcomeReportedAt &&
        now.getTime() - Date.parse(a.approvedAt ?? a.createdAt) < REPORT_MAX_AGE_MS,
    )
    .sort((a, b) => (a.approvedAt ?? "").localeCompare(b.approvedAt ?? ""))
    .flatMap((action) => {
      const outcome = describeOutcome(action);
      return outcome ? [{ action, outcome }] : [];
    });
}
