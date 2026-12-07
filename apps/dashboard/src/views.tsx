import { useState, type FormEvent } from "react";
import { ArrowRight, Check, Copy, PenLine, Send, X } from "lucide-react";

import { api, humanError, type Action, type ActionStatus, type AppConfig, type AuditEvent, type Draft, type Quota } from "./api";
import {
  Empty,
  ErrorNote,
  Fingerprint,
  Loading,
  PageHeader,
  Pill,
  formatDate,
  formatDay,
  isExpiringSoon,
  personName,
  timeLeft,
  useLoad,
  type Tone,
} from "./ui";

export type Go = (view: string) => void;
export type Toast = (text: string) => void;

export const STATUS: Record<ActionStatus, { label: string; tone: Tone }> = {
  pending: { label: "Esperando revisión", tone: "person" },
  approved: { label: "Aprobada, sin publicar", tone: "info" },
  rejected: { label: "Rechazada", tone: "bad" },
  executing: { label: "Publicando", tone: "live" },
  executed: { label: "Publicada", tone: "ok" },
  failed: { label: "Falló", tone: "bad" },
  expired: { label: "Vencida", tone: "mute" },
};

const OUTCOME: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Borrador creado", tone: "mute" },
  approved: { label: "Aprobada", tone: "info" },
  rejected: { label: "Rechazada", tone: "bad" },
  executing: { label: "Publicación iniciada", tone: "mute" },
  executed: { label: "Publicada", tone: "ok" },
  blocked_quota: { label: "Bloqueada por cupo", tone: "warn" },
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
  if ((e.outcome === "approved" || e.outcome === "rejected") && who) return `por ${who}`;
  if (e.outcome === "error" && e.detail) return humanError(e.detail);
  if (e.outcome === "blocked_quota") return "se alcanzó el límite diario";
  return "";
}

const SECTION_LABEL: Record<string, string> = { headline: "Titular", about: "Acerca de", experience: "Experiencia" };

/* ================= Resumen ================= */

export function OverviewView({ go }: { go: Go }) {
  const { data, error, reload } = useLoad(api.overview);
  if (!data) return <div className="page">{error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />}</div>;
  const pending = data.counts.pending ?? 0;
  const q = data.quota;
  const hr = new Date().getHours();
  const greet = hr < 12 ? "Buenos días" : hr < 19 ? "Buenas tardes" : "Buenas noches";

  const stats = [
    { v: pending, l: "Esperan tu revisión", s: pending ? "Revisar hoy" : "Nada pendiente", to: "aprobaciones", hot: pending > 0 },
    { v: `${q.used.publish_post}/${q.limits.publish_post}`, l: "Publicaciones hoy", s: `Cupo diario, ${q.timezone}`, to: "cupos" },
    { v: data.counts.executed ?? 0, l: "Publicadas en total", s: "Con aprobación humana", to: "publicaciones" },
    { v: data.conversations, l: "Respuestas redactadas", s: "Para enviar a mano", to: "conversaciones" },
    { v: data.profileChanges, l: "Cambios de perfil", s: "Sugeridos por el asistente", to: "perfil" },
  ];

  return (
    <div className="page">
      <PageHeader
        date
        title={greet}
        lede={
          pending > 0
            ? `El asistente dejó ${pending === 1 ? "1 publicación" : `${pending} publicaciones`} esperando tu revisión. Nada se publica sin tu aprobación.`
            : "No hay publicaciones esperando tu revisión. Nada se publica sin tu aprobación."
        }
        action={
          pending > 0 ? (
            <button className="btn primary" onClick={() => go("aprobaciones")}>
              Revisar ahora <ArrowRight size={15} />
            </button>
          ) : undefined
        }
      />

      {!data.publishingEnabled && (
        <div className="callout">
          <div>
            <b>LinkedIn no está conectado</b>
            <span>
              Puedes revisar y aprobar borradores, pero no se publicarán hasta que conectes tu cuenta en{" "}
              <a className="link" href="#/configuracion">Configuración</a>.
            </span>
          </div>
        </div>
      )}

      <section className="stats" aria-label="Resumen">
        {stats.map((s) => (
          <button key={s.l} className={`stat ${s.hot ? "hot" : ""}`} onClick={() => go(s.to)}>
            <span className="stat-v num">{s.v}</span>
            <span className="stat-l">{s.l}</span>
            <span className="stat-s">{s.s}</span>
          </button>
        ))}
      </section>

      <section className="panel">
        <div className="panel-h">
          <h2>Actividad reciente</h2>
          <button className="link" onClick={() => go("auditoria")}>
            Ver auditoría <ArrowRight size={13} />
          </button>
        </div>
        {data.recentAudit.length === 0 ? (
          <Empty title="Todavía no hay actividad">
            Cuando el asistente redacte una publicación, aparecerá aquí junto con cada decisión que tomes.
          </Empty>
        ) : (
          <ul className="log">
            {data.recentAudit.map((e, i) => (
              <li key={`${e.timestamp}-${i}`}>
                <time>{formatDate(e.timestamp)}</time>
                <span>
                  <Pill tone={OUTCOME[e.outcome]?.tone ?? "mute"}>{OUTCOME[e.outcome]?.label ?? e.outcome}</Pill>{" "}
                  {TYPE_LABEL[e.actionType] ?? e.actionType}
                  {auditDetail(e) ? <small className="muted"> · {auditDetail(e)}</small> : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ================= Aprobaciones ================= */

function NewDraft({ onCreated, toast }: { onCreated: () => void; toast: Toast }) {
  const [text, setText] = useState("");
  const [visibility, setVisibility] = useState<"PUBLIC" | "CONNECTIONS">("PUBLIC");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.createPost({ text, visibility });
      setText("");
      onCreated();
      toast("Borrador creado. Queda en la cola para tu revisión.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel draft-form" onSubmit={submit}>
      <label htmlFor="draft-text">
        <b>Escribir un borrador</b>
      </label>
      <textarea
        id="draft-text"
        value={text}
        maxLength={3000}
        rows={4}
        placeholder="Texto de la publicación"
        onChange={(e) => setText(e.target.value)}
        required
      />
      <div className="draft-row">
        <select value={visibility} onChange={(e) => setVisibility(e.target.value as "PUBLIC" | "CONNECTIONS")} aria-label="Visibilidad">
          <option value="PUBLIC">Visible para todos</option>
          <option value="CONNECTIONS">Solo contactos</option>
        </select>
        <small className="muted num">{text.length} / 3000</small>
        <button className="btn primary" disabled={busy || !text.trim()}>
          Crear borrador
        </button>
      </div>
      {error && <p className="form-err">{error}</p>}
    </form>
  );
}

function PostCard({
  action,
  config,
  reviewer,
  onChange,
  toast,
}: {
  action: Action;
  config: AppConfig | null;
  reviewer: string;
  onChange: () => void;
  toast: Toast;
}) {
  const [busy, setBusy] = useState<"" | "approve" | "reject" | "execute">("");
  const [message, setMessage] = useState("");

  async function act(kind: "approve" | "reject" | "execute") {
    setBusy(kind);
    setMessage("");
    try {
      if (kind === "approve") {
        await api.approve(action, reviewer || undefined);
        toast("Publicación aprobada");
      }
      if (kind === "reject") {
        await api.reject(action, reviewer || undefined);
        toast("Publicación rechazada");
      }
      if (kind === "execute") {
        await api.execute(action);
        toast("Publicada en LinkedIn");
      }
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy("");
      onChange();
    }
  }

  const s = STATUS[action.status];
  return (
    <article className={`post-card s-${action.status}`}>
      <header>
        <Pill tone={s.tone}>{s.label}</Pill>
        <small className="muted">{action.payload.visibility === "PUBLIC" ? "Visible para todos" : "Solo contactos"}</small>
        {isExpiringSoon(action.expiresAt) ? (
          <Pill tone="warn">{timeLeft(action.expiresAt)}</Pill>
        ) : (
          <small className="muted">{timeLeft(action.expiresAt)}</small>
        )}
      </header>
      <p className="post-text">{action.payload.text}</p>
      <footer>
        <Fingerprint hash={action.payloadHash} />
        <div className="post-actions">
          {action.status === "pending" && (
            <>
              <button className="btn ghost danger" disabled={!!busy} onClick={() => act("reject")}>
                <X size={15} /> {busy === "reject" ? "Rechazando…" : "Rechazar"}
              </button>
              <button className="btn primary" disabled={!!busy} onClick={() => act("approve")}>
                <Check size={15} /> {busy === "approve" ? "Aprobando…" : "Aprobar"}
              </button>
            </>
          )}
          {action.status === "approved" &&
            (config?.publishingEnabled ? (
              <button className="btn primary" disabled={!!busy} onClick={() => act("execute")}>
                <Send size={15} /> {busy === "execute" ? "Publicando…" : "Publicar en LinkedIn"}
              </button>
            ) : (
              <small className="muted">
                Se publicará cuando conectes LinkedIn en <a className="link" href="#/configuracion">Configuración</a>.
              </small>
            ))}
        </div>
      </footer>
      {message && <p className="form-err">{message}</p>}
    </article>
  );
}

export function ApprovalsView({ config, onChanged, toast }: { config: AppConfig | null; onChanged: () => void; toast: Toast }) {
  const { data, error, loading, reload: reloadQueue } = useLoad(api.actions);
  const [reviewer, setReviewer] = useState(() => localStorage.getItem("social-pilot.reviewer") ?? "");
  const [writing, setWriting] = useState(false);
  const reload = () => {
    void reloadQueue();
    onChanged();
  };
  const queue = (data ?? []).filter((a) => a.status === "pending" || a.status === "approved" || a.status === "executing");

  return (
    <div className="page narrow">
      <PageHeader
        title="Aprobaciones"
        lede="Lee el texto completo antes de decidir. La franja de color es la huella del contenido: lo que apruebas es exactamente lo que se publicará, y si el texto cambiara después, la aprobación se rechaza."
        action={
          <button className="btn ghost" onClick={() => setWriting(!writing)}>
            <PenLine size={15} /> {writing ? "Cerrar borrador" : "Escribir un borrador"}
          </button>
        }
      />
      <div className="reviewer">
        <label htmlFor="reviewer">Revisas como</label>
        <input
          id="reviewer"
          value={reviewer}
          placeholder="tu nombre"
          maxLength={100}
          onChange={(e) => {
            setReviewer(e.target.value);
            localStorage.setItem("social-pilot.reviewer", e.target.value);
          }}
        />
      </div>
      {writing && <NewDraft onCreated={reload} toast={toast} />}
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data && <Loading />}
      {data && queue.length === 0 && (
        <div className="panel">
          <Empty title="La cola está vacía">Cuando el asistente proponga una publicación, la verás aquí para aprobarla o rechazarla.</Empty>
        </div>
      )}
      <div className="queue-list">
        {queue.map((a) => (
          <PostCard key={a.id} action={a} config={config} reviewer={reviewer} onChange={reload} toast={toast} />
        ))}
      </div>
    </div>
  );
}

/* ================= Publicaciones ================= */

export function PostsView() {
  const { data, error, loading, reload } = useLoad(api.actions);
  const history = (data ?? []).filter((a) => ["executed", "failed", "rejected", "expired"].includes(a.status));
  return (
    <div className="page narrow">
      <PageHeader title="Publicaciones" lede="Lo publicado, lo rechazado y lo que venció sin decidirse, con quién lo aprobó." />
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data && <Loading />}
      {data && history.length === 0 ? (
        <div className="panel">
          <Empty title="Aún no hay publicaciones">Las publicaciones aprobadas y publicadas quedan registradas aquí.</Empty>
        </div>
      ) : (
        <ul className="history panel">
          {history.map((a) => (
            <li key={a.id}>
              <div className="h-head">
                <Pill tone={STATUS[a.status].tone}>{STATUS[a.status].label}</Pill>
                <small className="muted">{formatDate(a.executedAt ?? a.rejectedAt ?? a.createdAt)}</small>
              </div>
              <p className="post-text">{a.payload.text}</p>
              <div className="h-meta">
                {personName(a.approvedBy) && <small>Aprobada por {personName(a.approvedBy)}</small>}
                {personName(a.rejectedBy) && <small>Rechazada por {personName(a.rejectedBy)}</small>}
                {a.result?.postUrn && (
                  <small>
                    Publicada como <code>{a.result.postUrn}</code>
                  </small>
                )}
                {a.error && <small className="miss">No se publicó: {humanError(a.error)}</small>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ================= Conversaciones y perfil ================= */

function CopyButton({ text, toast }: { text: string; toast: Toast }) {
  return (
    <button
      className="btn ghost sm"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        toast("Texto copiado");
      }}
    >
      <Copy size={14} /> Copiar texto
    </button>
  );
}

export function ConversationsView({ toast }: { toast: Toast }) {
  const { data, error, loading, reload } = useLoad(() => api.drafts("message_reply"));
  return (
    <div className="page narrow">
      <PageHeader
        title="Conversaciones"
        lede="Respuestas que el asistente redactó para tus conversaciones. LinkedIn no permite leer ni enviar mensajes por su API para cuentas personales, así que cópialas y envíalas tú."
      />
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data && <Loading />}
      {data && data.length === 0 && (
        <div className="panel">
          <Empty title="Sin conversaciones todavía">Cuando pidas al asistente que responda un mensaje, el borrador aparecerá aquí.</Empty>
        </div>
      )}
      <div className="thread-list">
        {(data ?? []).map((d: Draft) =>
          d.kind === "message_reply" ? (
            <article key={d.id} className="panel thread">
              <div className="panel-h">
                <small className="muted">
                  Conversación <code>{d.threadId}</code> · {formatDate(d.createdAt)}
                </small>
                {d.tone && <Pill>{d.tone === "warm" ? "Cálido" : d.tone === "direct" ? "Directo" : "Neutral"}</Pill>}
              </div>
              <div className="bubble">{d.draft}</div>
              <CopyButton text={d.draft} toast={toast} />
            </article>
          ) : null,
        )}
      </div>
    </div>
  );
}

export function ProfileView({ toast }: { toast: Toast }) {
  const { data, error, loading, reload } = useLoad(() => api.drafts("profile_update"));
  return (
    <div className="page narrow">
      <PageHeader
        title="Cambios de perfil"
        lede="Sugerencias del asistente para tu perfil. Se aplican a mano en LinkedIn: la API oficial no permite editar el perfil."
      />
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data && <Loading />}
      {data && data.length === 0 && (
        <div className="panel">
          <Empty title="Sin cambios sugeridos">Cuando el asistente proponga un nuevo titular, extracto o experiencia, lo verás aquí.</Empty>
        </div>
      )}
      <div className="thread-list">
        {(data ?? []).map((d) =>
          d.kind === "profile_update" ? (
            <article key={d.id} className="panel">
              <div className="panel-h">
                <h2>{SECTION_LABEL[d.section]}</h2>
                <small className="muted">{formatDate(d.createdAt)}</small>
              </div>
              <p className="post-text">{d.proposedText}</p>
              {d.rationale && <p className="note">Por qué: {d.rationale}</p>}
              <div className="mt">
                <CopyButton text={d.proposedText} toast={toast} />
              </div>
            </article>
          ) : null,
        )}
      </div>
    </div>
  );
}

/* ================= Auditoría y cupos ================= */

export function AuditView() {
  const { data, error, loading, reload } = useLoad(api.audit);
  return (
    <div className="page">
      <PageHeader title="Auditoría" lede="Registro que solo crece: cada borrador, decisión y publicación queda anotado y no se puede borrar desde aquí." />
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data && <Loading />}
      {data && data.length === 0 && (
        <div className="panel">
          <Empty title="El registro está vacío">Todavía no ocurrió nada.</Empty>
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
    </div>
  );
}

export function QuotaView() {
  const { data, error, reload } = useLoad<Quota>(api.quota);
  if (!data) return <div className="page">{error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />}</div>;
  return (
    <div className="page narrow">
      <PageHeader
        title="Cupos"
        lede={`Límites de hoy, ${formatDay(data.date)}. Se reinician a medianoche. Las publicaciones cuentan cuando se publican; las respuestas y los cambios de perfil, cuando el asistente los redacta.`}
      />
      <section className="panel">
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
      </section>
    </div>
  );
}
