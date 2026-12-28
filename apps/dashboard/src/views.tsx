import { useState } from "react";
import { CalendarClock, ExternalLink, Send, ShieldCheck } from "lucide-react";

import { api, humanError, type Action, type ActionStatus, type AppConfig, type AuditEvent, type Quota } from "./api";
import {
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  Pill,
  formatDate,
  formatDay,
  formatWhen,
  personName,
  useLoad,
  type ToastFn,
  type Tone,
} from "./ui";
import { QUOTA_LABEL, actionText, deliveryLabel, isConnectorCall, networkOf, networkReady, targetLabel } from "./networks";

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
  retry: { label: "Reintento", tone: "warn" },
  expired: { label: "Vencida", tone: "mute" },
  error: { label: "Error", tone: "bad" },
};

const TYPE_LABEL: Record<string, string> = {
  publish_post: "Publicación",
  send_message: "Mensaje de WhatsApp",
  connector_call: "Acción de un conector",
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

function statusLabel(a: Action): string {
  if (a.uncertain) return "Resultado incierto";
  const delivery = deliveryLabel(a);
  if (delivery) return delivery[0];
  return isConnectorCall(a) && a.status === "executed" ? "Ejecutada" : STATUS[a.status].label;
}

/** Enlace a lo publicado: LinkedIn por URN; Facebook, Telegram y Bluesky por la URL que devolvió su API. */
export function publishedUrl(a: Action): string | undefined {
  if (isConnectorCall(a)) return undefined;
  if (networkOf(a) === "linkedin") return linkedinUrl(a.result?.postUrn);
  const url = a.result?.url;
  return url && /^https:\/\/((www\.)?facebook\.com|t\.me|bsky\.app)\/[\w./?=&:-]+$/.test(url) ? url : undefined;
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

/** Una semana desde hoy: lo programado y lo publicado, por día. */
function WeekStrip({ actions }: { actions: Action[] }) {
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + i));
  const sameDay = (iso: string | undefined, d: Date) => {
    if (!iso) return false;
    const x = new Date(iso);
    return x.getFullYear() === d.getFullYear() && x.getMonth() === d.getMonth() && x.getDate() === d.getDate();
  };
  return (
    <ol className="week" aria-label="Próximos 7 días">
      {days.map((d, i) => {
        const scheduled = actions.filter((a) => a.status === "approved" && sameDay(a.scheduledFor, d));
        const published = actions.filter((a) => a.status === "executed" && sameDay(a.executedAt, d));
        const items = [
          ...published.map((a) => ({ a, at: a.executedAt ?? "", kind: "ok" as const })),
          ...scheduled.map((a) => ({ a, at: a.scheduledFor ?? "", kind: "info" as const })),
        ].sort((x, y) => x.at.localeCompare(y.at));
        return (
          <li key={d.toISOString()} className={i === 0 ? "today" : ""}>
            <span className="wd">{i === 0 ? "Hoy" : d.toLocaleDateString("es", { weekday: "short" })}</span>
            <span className="dn num">{d.getDate()}</span>
            {items.map(({ a, at, kind }) => (
              <span key={a.id} className={`slot ${kind}`} title={actionText(a)}>
                {new Date(at).toLocaleTimeString("es", { hour: "numeric", minute: "2-digit" })}
              </span>
            ))}
          </li>
        );
      })}
    </ol>
  );
}

export function CalendarView({ config, toast }: { config: AppConfig | null; toast: ToastFn }) {
  const { data, error, loading, reload } = useLoad(api.actions);
  const scheduled = (data ?? [])
    .filter((a) => a.status === "approved" && a.scheduledFor)
    .sort((x, y) => (x.scheduledFor ?? "").localeCompare(y.scheduledFor ?? ""));

  async function run(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      toast(ok);
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    } finally {
      void reload();
    }
  }
  const [filter, setFilter] = useState<HistoryFilter>("todo");
  const history = (data ?? []).filter((a) => ["executed", "failed", "rejected", "expired"].includes(a.status));
  const shown = history.filter((a) => filter === "todo" || a.status === filter);
  const count = (f: HistoryFilter) => (f === "todo" ? history.length : history.filter((a) => a.status === f).length);

  return (
    <div className="page narrow">
      <PageHeader title="Calendario" lede="Lo que se publicará esta semana y todo lo que ya pasó por tus manos." />
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data && <Loading />}
      {data && <WeekStrip actions={data} />}
      {scheduled.length > 0 && (
        <section className="panel sched">
          <h2>Programadas</h2>
          <ul>
            {scheduled.map((a) => {
              const connector = isConnectorCall(a);
              const ready = connector || networkReady(config, networkOf(a));
              return (
                <li key={a.id}>
                  <span className="when">
                    <CalendarClock size={15} aria-hidden="true" /> {formatWhen(a.scheduledFor ?? "")}
                  </span>
                  <p>
                    <Pill tone="mute">{targetLabel(a)}</Pill> {actionText(a)}
                  </p>
                  <div className="sched-a">
                    {!ready && <small className="miss">Conecta {targetLabel(a)} antes de esa hora.</small>}
                    <button
                      className="btn ghost sm"
                      onClick={() => run(() => api.unschedule(a), connector ? "Programación cancelada. La acción volvió a Hoy." : "Programación cancelada. La publicación volvió a Hoy.")}
                    >
                      Cancelar programación
                    </button>
                    {ready && (
                      <button
                        className="btn primary sm"
                        onClick={() => run(() => api.execute(a), connector ? `Ejecutada en ${targetLabel(a)}` : `Publicada en ${targetLabel(a)}`)}
                      >
                        <Send size={14} /> {connector ? "Ejecutar ahora" : "Publicar ahora"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <h2 className="sub-h">Historial</h2>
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
          <Empty title="Aún no hay historial">Cuando apruebes y publiques, quedarán aquí con su red y un enlace cuando la red lo entregue.</Empty>
        </div>
      ) : (
        shown.length > 0 && (
          <ul className="history panel">
            {shown.map((a) => {
              const url = publishedUrl(a);
              return (
                <li key={a.id}>
                  <div className="h-head">
                    <Pill tone={a.uncertain ? "warn" : (deliveryLabel(a)?.[1] ?? STATUS[a.status].tone)}>{statusLabel(a)}</Pill>
                    <Pill tone="mute">{targetLabel(a)}</Pill>
                    <small className="muted">{formatDate(a.executedAt ?? a.rejectedAt ?? a.createdAt)}</small>
                    {a.status === "executed" && !isConnectorCall(a) && (
                      <small className="verified" title={`El texto publicado coincide con el aprobado (huella ${a.payloadHash.slice(0, 12)})`}>
                        <ShieldCheck size={13} /> Verificada
                      </small>
                    )}
                  </div>
                  <p className="post-text">{actionText(a)}</p>
                  {isConnectorCall(a) && a.result?.text && <pre className="connector-result">{a.result.text}</pre>}
                  <div className="h-meta">
                    {personName(a.approvedBy) && <small>Aprobada por {personName(a.approvedBy)}</small>}
                    {personName(a.rejectedBy) && <small>Rechazada por {personName(a.rejectedBy)}</small>}
                    {a.rejectionReason && <small>Motivo: {a.rejectionReason}</small>}
                    {url && (
                      <a className="link" href={url} target="_blank" rel="noreferrer">
                        Ver en {targetLabel(a)} <ExternalLink size={13} />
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
          {data ? `Hoy, ${formatDay(data.date)}. ` : ""}Se reinician a medianoche. Las publicaciones y los mensajes cuentan cuando salen; las
          respuestas y los cambios de perfil, cuando el asistente los redacta.
        </p>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <div className="panel">
          <ul className="bars quota">
            {Object.keys(data.limits).map((k) => {
              const limit = data.limits[k] ?? 0;
              const used = data.used[k] ?? 0;
              const pct = limit === 0 ? 100 : Math.min(100, (used / limit) * 100);
              return (
                <li key={k}>
                  <span>{QUOTA_LABEL[k] ?? k}</span>
                  <span
                    className="track"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={limit}
                    aria-valuenow={used}
                    aria-label={QUOTA_LABEL[k] ?? k}
                  >
                    <i className={pct >= 100 ? "" : "soft"} style={{ width: `${pct}%` }} />
                  </span>
                  <b className="num">
                    {used}/{limit}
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
