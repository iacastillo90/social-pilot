import { useState } from "react";
import { Check, Plug, X } from "lucide-react";
import type { Action } from "../api";
import { Pill, isExpiringSoon, timeLeft } from "../ui";
import type { Decision } from "./common";

/**
 * Acción que el asistente quiere hacer en un conector (por ejemplo, crear un
 * evento en el calendario). Se muestra la herramienta y cada argumento completo,
 * tal como se va a enviar: es lo que se aprueba, y el hash lo protege. El resumen
 * (que corta los valores largos) queda para Telegram y la voz.
 */
function argRows(action: Action): [string, string][] {
  const args = action.payload.args;
  if (args && typeof args === "object") {
    return Object.entries(args).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v, null, 2)]);
  }
  return (action.payload.summary ?? "")
    .split("\n")
    .slice(1)
    .map((line) => {
      const at = line.indexOf(": ");
      return at > 0 ? [line.slice(0, at), line.slice(at + 2)] : [line, ""];
    });
}

export function ConnectorItem({ action, onDecide }: { action: Action; onDecide: (kind: Decision, extra?: string) => void }) {
  const [rejecting, setRejecting] = useState(false);
  const pending = action.status === "pending";
  const title = (action.payload.summary ?? "").split("\n")[0] || `${action.payload.connectorName ?? "Conector"} · ${action.payload.tool ?? ""}`;
  const args = argRows(action);
  const connector = action.payload.connectorName ?? "un conector";

  return (
    <article className={`inbox-card s-${action.status}`} aria-label={`Acción en ${connector}`}>
      <header className="ic-h">
        <Pill tone={pending ? "person" : "info"}>{pending ? "Acción para revisar" : "Aprobada, falta ejecutar"}</Pill>
        <Pill tone="mute">
          <Plug size={12} aria-hidden="true" /> {connector}
        </Pill>
        {isExpiringSoon(action.expiresAt) ? (
          <Pill tone="warn">{timeLeft(action.expiresAt)}</Pill>
        ) : (
          <small className="muted">{timeLeft(action.expiresAt)}</small>
        )}
      </header>
      <div className="connector-call">
        <b>{title}</b>
        {args.length > 0 ? (
          <dl>
            {args.map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="muted">Sin datos adicionales.</p>
        )}
      </div>
      <footer className="ic-a">
        {pending && !rejecting && (
          <>
            <button className="btn ghost danger" onClick={() => setRejecting(true)}>
              <X size={15} /> Rechazar
            </button>
            <span className="grow" />
            <button className="btn primary" onClick={() => onDecide("publish")}>
              <Check size={15} /> Aprobar y ejecutar
            </button>
          </>
        )}
        {pending && rejecting && (
          <div className="reasons" role="group" aria-label="¿Por qué la rechazas?">
            <span className="muted">¿Por qué no?</span>
            {["No era eso", "Datos equivocados", "Ya no hace falta"].map((r) => (
              <button key={r} className="chip" onClick={() => onDecide("reject", r)}>
                {r}
              </button>
            ))}
            <button className="chip" onClick={() => onDecide("reject")}>Sin motivo</button>
            <button className="link" onClick={() => setRejecting(false)}>Cancelar</button>
          </div>
        )}
        {action.status === "approved" && (
          <>
            <span className="grow" />
            <button className="btn primary" onClick={() => onDecide("publish")}>
              <Check size={15} /> Ejecutar ahora
            </button>
          </>
        )}
      </footer>
    </article>
  );
}
