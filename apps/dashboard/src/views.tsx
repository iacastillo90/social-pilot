import { useState } from "react";
import { ExternalLink, ShieldCheck } from "lucide-react";

import { api, humanError, type ActionStatus, type AuditEvent, type Quota } from "./api";
import { Empty, ErrorNote, Loading, PageHeader, Pill, formatDate, formatDay, personName, useLoad, type Tone } from "./ui";

export const STATUS: Record<ActionStatus, { label: string; tone: Tone }> = {
  pending: { label: "Esperando revisión", tone: "person" },
  approved: { label: "Aprobada, sin publicar", tone: "info" },
  rejected: { label: "Rechazada", tone: "bad" },
  executing: { label: "Publicando", tone: "live" },
  executed: { label: "Publicada", tone: "ok" },
  failed: { label: "No se publicó", tone: "bad" },
  expired: { label: "Vencida", tone: "mute" },
};

const OUTCOME: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Borrador creado", tone: "mute" },
  edited: { label: "Editada", tone: "mute" },
  approved: { label: "Aprobada", tone: "info" },
  rejected: { label: "Rechazada", tone: "bad" },
  executing: { label: "Publicación iniciada", tone: "mute" },
  executed: { label: "Publicada", tone: "ok" },
  blocked_quota: { label: "Límite diario", tone: "warn" },
  expired: { label: "Vencida", tone: "mute" },
  error: { label: "Error", tone: "bad" },
};

const TYPE_LABEL: Record<string, string> = {
  publish_post: "Publicación",
  message_reply: "Respuesta a mensaje",
  profile_update: "Cambio de perfil",
};

/** Frase del registro en lenguaje del cliente: quién decidió, o el error traducido. */
function auditDetail(e: AuditEvent): string {
  const who = personName(e.actor);
  const by = who ? `por ${who}` : "";
  if (e.outcome === "rejected" && e.reason) return [by, `“${e.reason}”`].filter(Boolean).join(" · ");
  if (e.outcome === "approved" || e.outcome === "rejected" || e.outcome === "edited") return by;
  if (e.outcome === "error" && e.detail) return humanError(e.detail);
  if (e.outcome === "blocked_quota") return "se alcanzó el límite diario";
  return "";
}

/** Enlace público a una publicación a partir del URN que devuelve la API de LinkedIn. */
export function linkedinUrl(urn: string | undefined): string | undefined {
  return urn && /^urn:li:(share|ugcPost|activity):[\w-]+$/.test(urn) ? `https://www.linkedin.com/feed/update/${urn}/` : undefined;
}

/* ================= Calendario (historial) ================= */

type HistoryFilter = "todo" | "executed" | "rejected" | "expired" | "failed";
const HISTORY_FILTERS: [HistoryFilter, string][] = [
  ["todo", "Todo"],
  ["executed", "Publicadas"],
  ["rejected", "Rechazadas"],
  ["expired", "Vencidas"],
  ["failed", "Con error"],
];

export function CalendarView() {
  const { data, error, loading, reload } = useLoad(api.actions);
  const [filter, setFilter] = useState<HistoryFilter>("todo");
  const history = (data ?? []).filter((a) => ["executed", "failed", "rejected", "expired"].includes(a.status));
  const shown = history.filter((a) => filter === "todo" || a.status === filter);
  const count = (f: HistoryFilter) => (f === "todo" ? history.length : history.filter((a) => a.status === f).length);

  return (
    <div className="page narrow">
      <PageHeader title="Calendario" lede="Lo que se publicó, lo que rechazaste y lo que venció sin decidirse." />
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data && <Loading />}
      {history.length > 0 && (
        <div className="chips" role="group" aria-label="Mostrar">
          {HISTORY_FILTERS.map(([k, label]) =>
            k === "todo" || count(k) > 0 ? (
              <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
                {label} <span className="num">{count(k)}</span>
              </button>
            ) : null,
          )}
        </div>
      )}
      {data && history.length === 0 ? (
        <div className="panel">
          <Empty title="Aún no hay publicaciones">Cuando apruebes y publiques, quedarán aquí con un enlace a LinkedIn.</Empty>
        </div>
      ) : (
        shown.length > 0 && (
          <ul className="history panel">
            {shown.map((a) => {
              const url = linkedinUrl(a.result?.postUrn);
              return (
                <li key={a.id}>
                  <div className="h-head">
                    <Pill tone={STATUS[a.status].tone}>{STATUS[a.status].label}</Pill>
                    <small className="muted">{formatDate(a.executedAt ?? a.rejectedAt ?? a.createdAt)}</small>
                    {a.status === "executed" && (
                      <small className="verified" title={`El texto publicado coincide con el aprobado (huella ${a.payloadHash.slice(0, 12)})`}>
                        <ShieldCheck size={13} /> Verificada
                      </small>
                    )}
                  </div>
                  <p className="post-text">{a.payload.text}</p>
                  <div className="h-meta">
                    {personName(a.approvedBy) && <small>Aprobada por {personName(a.approvedBy)}</small>}
                    {personName(a.rejectedBy) && <small>Rechazada por {personName(a.rejectedBy)}</small>}
                    {a.rejectionReason && <small>Motivo: {a.rejectionReason}</small>}
                    {url && (
                      <a className="link" href={url} target="_blank" rel="noreferrer">
                        Ver en LinkedIn <ExternalLink size={13} />
                      </a>
                    )}
                    {a.error && <small className="miss">{humanError(a.error)}</small>}
                  </div>
                </li>
              );
            })}
          </ul>
        )
      )}
    </div>
  );
}

/* ================= Actividad y límites (dentro de Ajustes) ================= */

export function ActivityPanel() {
  const { data, error, loading, reload } = useLoad(api.audit);
  return (
    <section className="settings-block">
      <div className="sec-h">
        <h2>Actividad</h2>
        <p className="muted">Cada borrador, decisión y publicación queda anotado aquí, y no se puede borrar.</p>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data && <Loading />}
      {data && data.length === 0 && (
        <div className="panel">
          <Empty title="Todavía no hay actividad">Cuando el asistente prepare algo, quedará anotado aquí.</Empty>
        </div>
      )}
      {data && data.length > 0 && (
        <div className="table-wrap">
          <table className="table audit">
            <thead>
              <tr>
                <th scope="col">Cuándo</th>
                <th scope="col">Qué pasó</th>
                <th scope="col">Tipo</th>
                <th scope="col">Detalle</th>
              </tr>
            </thead>
            <tbody>
              {data.map((e: AuditEvent, i) => (
                <tr key={`${e.timestamp}-${i}`}>
                  <td className="num nowrap" data-l="Cuándo">{formatDate(e.timestamp)}</td>
                  <td data-l="Qué pasó">
                    <Pill tone={OUTCOME[e.outcome]?.tone ?? "mute"}>{OUTCOME[e.outcome]?.label ?? e.outcome}</Pill>
                  </td>
                  <td data-l="Tipo">{TYPE_LABEL[e.actionType] ?? e.actionType}</td>
                  <td className="muted" data-l="Detalle">{auditDetail(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function LimitsPanel() {
  const { data, error, reload } = useLoad<Quota>(api.quota);
  return (
    <section className="settings-block">
      <div className="sec-h">
        <h2>Límites diarios</h2>
        <p className="muted">
          {data ? `Hoy, ${formatDay(data.date)}. ` : ""}Se reinician a medianoche. Las publicaciones cuentan cuando se publican; las
          respuestas y los cambios de perfil, cuando el asistente los redacta.
        </p>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <div className="panel">
          <ul className="bars quota">
            {(Object.keys(data.limits) as (keyof Quota["limits"])[]).map((k) => {
              const pct = data.limits[k] === 0 ? 100 : Math.min(100, (data.used[k] / data.limits[k]) * 100);
              return (
                <li key={k}>
                  <span>{TYPE_LABEL[k]}</span>
                  <span
                    className="track"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={data.limits[k]}
                    aria-valuenow={data.used[k]}
                    aria-label={TYPE_LABEL[k]}
                  >
                    <i className={pct >= 100 ? "" : "soft"} style={{ width: `${pct}%` }} />
                  </span>
                  <b className="num">
                    {data.used[k]}/{data.limits[k]}
                  </b>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
