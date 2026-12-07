import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";

import {
  api,
  ApiError,
  getToken,
  setToken,
  type Action,
  type ActionStatus,
  type AppConfig,
  type AuditEvent,
  type Draft,
  type Quota,
} from "./api";
import { SettingsView } from "./Settings";

type View =
  | "resumen"
  | "aprobaciones"
  | "publicaciones"
  | "conversaciones"
  | "perfil"
  | "auditoria"
  | "cupos"
  | "configuracion";

const VIEWS: { id: View; label: string }[] = [
  { id: "resumen", label: "Resumen" },
  { id: "aprobaciones", label: "Aprobaciones" },
  { id: "publicaciones", label: "Publicaciones" },
  { id: "conversaciones", label: "Conversaciones" },
  { id: "perfil", label: "Cambios de perfil" },
  { id: "auditoria", label: "Auditoría" },
  { id: "cupos", label: "Cupos" },
  { id: "configuracion", label: "Configuración" },
];

const STATUS_LABEL: Record<ActionStatus, string> = {
  pending: "Esperando revisión",
  approved: "Aprobada, sin publicar",
  rejected: "Rechazada",
  executing: "Publicando",
  executed: "Publicada",
  failed: "Falló",
  expired: "Vencida",
};

const OUTCOME_LABEL: Record<string, string> = {
  pending: "Borrador creado",
  approved: "Aprobada",
  rejected: "Rechazada",
  executing: "Publicación iniciada",
  executed: "Publicada",
  blocked_quota: "Bloqueada por cupo",
  expired: "Vencida",
  error: "Error",
};

const TYPE_LABEL: Record<string, string> = {
  publish_post: "Publicación",
  message_reply: "Respuesta a mensaje",
  profile_update: "Cambio de perfil",
};

const SECTION_LABEL: Record<string, string> = { headline: "Titular", about: "Acerca de", experience: "Experiencia" };

function currentView(): View {
  const id = window.location.hash.replace("#/", "").split("?")[0] as View;
  return VIEWS.some((v) => v.id === id) ? id : "resumen";
}

function formatDate(iso: string | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" });
}

function timeLeft(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "vencida";
  const min = Math.round(ms / 60000);
  return min < 60 ? `vence en ${min} min` : `vence en ${Math.round(min / 60)} h`;
}

/**
 * Huella visual del hash SHA-256: 16 franjas de color derivadas de los primeros
 * bytes. Si el contenido cambia, la huella cambia y salta a la vista.
 */
function Fingerprint({ hash }: { hash: string }) {
  const cells = useMemo(
    () => Array.from({ length: 16 }, (_, i) => parseInt(hash.slice(i * 2, i * 2 + 2), 16)),
    [hash],
  );
  return (
    <div className="fingerprint" title={`SHA-256 ${hash}`}>
      <div className="fingerprint-strip" aria-hidden="true">
        {cells.map((byte, i) => (
          <span key={i} style={{ background: `hsl(${Math.round((byte / 255) * 360)} 55% ${i % 2 ? 42 : 58}%)` }} />
        ))}
      </div>
      <code>{hash.slice(0, 12)}</code>
    </div>
  );
}

function useLoad<T>(load: () => Promise<T>, refreshMs = 10000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(async () => {
    try {
      setData(await loadRef.current());
      setError(null);
    } catch (e) {
      setError(e as Error);
    }
  }, []);

  useEffect(() => {
    void reload();
    const t = window.setInterval(() => void reload(), refreshMs);
    return () => window.clearInterval(t);
  }, [reload, refreshMs]);

  return { data, error, reload };
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}

function ErrorNote({ error }: { error: Error | null }) {
  if (!error) return null;
  return <p className="error-note">No se pudo cargar: {error.message}</p>;
}

/* ---------- Resumen ---------- */

function OverviewView({ go }: { go: (v: View) => void }) {
  const { data, error } = useLoad(api.overview);
  if (!data) return <ErrorNote error={error} />;
  const pending = data.counts.pending ?? 0;
  const q = data.quota;
  return (
    <>
      <section className="lead">
        {pending > 0 ? (
          <>
            <h2>
              {pending === 1 ? "Hay 1 publicación esperando tu revisión." : `Hay ${pending} publicaciones esperando tu revisión.`}
            </h2>
            <button className="btn primary" onClick={() => go("aprobaciones")}>
              Revisar ahora
            </button>
          </>
        ) : (
          <h2>No hay nada esperando tu revisión.</h2>
        )}
        {!data.publishingEnabled && (
          <p className="notice">
            La publicación está desactivada porque LinkedIn no está conectado. Puedes revisar y aprobar borradores, y
            conectar tu cuenta en <a href="#/configuracion">Configuración</a>.
          </p>
        )}
      </section>

      <section className="stats">
        <Stat value={`${q.used.publish_post} de ${q.limits.publish_post}`} label="publicaciones hoy" />
        <Stat value={String(data.counts.executed ?? 0)} label="publicadas en total" />
        <Stat value={String(data.conversations)} label="respuestas redactadas" />
        <Stat value={String(data.profileChanges)} label="cambios de perfil sugeridos" />
      </section>

      <section>
        <h3 className="section-title">Actividad reciente</h3>
        {data.recentAudit.length === 0 ? (
          <Empty title="Todavía no hay actividad">
            Cuando el asistente redacte una publicación, aparecerá aquí junto con cada decisión que tomes.
          </Empty>
        ) : (
          <AuditList events={data.recentAudit} />
        )}
      </section>
    </>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="stat">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

/* ---------- Aprobaciones ---------- */

function NewDraft({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [visibility, setVisibility] = useState<"PUBLIC" | "CONNECTIONS">("PUBLIC");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <button className="btn ghost" onClick={() => setOpen(true)}>
        Escribir un borrador
      </button>
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.createPost({ text, visibility });
      setText("");
      setOpen(false);
      onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="new-draft" onSubmit={submit}>
      <label htmlFor="draft-text">Texto de la publicación</label>
      <textarea id="draft-text" value={text} maxLength={3000} rows={5} onChange={(e) => setText(e.target.value)} required />
      <div className="row">
        <label>
          Visible para{" "}
          <select value={visibility} onChange={(e) => setVisibility(e.target.value as "PUBLIC" | "CONNECTIONS")}>
            <option value="PUBLIC">Todos</option>
            <option value="CONNECTIONS">Solo contactos</option>
          </select>
        </label>
        <span className="muted">{text.length} / 3000</span>
      </div>
      {error && <p className="error-note">{error}</p>}
      <div className="row">
        <button className="btn primary" disabled={busy || !text.trim()}>
          Crear borrador
        </button>
        <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
      <p className="muted small">El borrador queda en la cola. Nada se publica sin que lo apruebes.</p>
    </form>
  );
}

function PostCard({
  action,
  config,
  reviewer,
  onChange,
}: {
  action: Action;
  config: AppConfig | null;
  reviewer: string;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState<"" | "approve" | "reject" | "execute">("");
  const [message, setMessage] = useState("");

  async function act(kind: "approve" | "reject" | "execute") {
    setBusy(kind);
    setMessage("");
    try {
      if (kind === "approve") await api.approve(action, reviewer || undefined);
      if (kind === "reject") await api.reject(action, reviewer || undefined);
      if (kind === "execute") await api.execute(action);
      onChange();
    } catch (e) {
      setMessage((e as Error).message);
      onChange();
    } finally {
      setBusy("");
    }
  }

  return (
    <article className={`post-card status-${action.status}`}>
      <header>
        <span className={`badge ${action.status}`}>{STATUS_LABEL[action.status]}</span>
        <span className="muted">
          {action.payload.visibility === "PUBLIC" ? "Visible para todos" : "Solo contactos"}
        </span>
        <span className="muted">{timeLeft(action.expiresAt)}</span>
      </header>
      <p className="post-text">{action.payload.text}</p>
      <footer>
        <Fingerprint hash={action.payloadHash} />
        <div className="actions">
          {action.status === "pending" && (
            <>
              <button className="btn reject" disabled={!!busy} onClick={() => act("reject")}>
                {busy === "reject" ? "Rechazando…" : "Rechazar"}
              </button>
              <button className="btn approve" disabled={!!busy} onClick={() => act("approve")}>
                {busy === "approve" ? "Aprobando…" : "Aprobar"}
              </button>
            </>
          )}
          {action.status === "approved" &&
            (config?.publishingEnabled ? (
              <button className="btn primary" disabled={!!busy} onClick={() => act("execute")}>
                {busy === "execute" ? "Publicando…" : "Publicar en LinkedIn"}
              </button>
            ) : (
              <span className="muted small">
                Se publicará cuando conectes LinkedIn en <a href="#/configuracion">Configuración</a>.
              </span>
            ))}
        </div>
      </footer>
      {message && <p className="error-note">{message}</p>}
    </article>
  );
}

function ApprovalsView({ config, onChanged }: { config: AppConfig | null; onChanged: () => void }) {
  const { data, error, reload: reloadQueue } = useLoad(api.actions);
  const reload = () => {
    void reloadQueue();
    onChanged();
  };
  const [reviewer, setReviewer] = useState(() => localStorage.getItem("social-pilot.reviewer") ?? "");
  const queue = (data ?? []).filter((a) => a.status === "pending" || a.status === "approved" || a.status === "executing");

  return (
    <>
      <section className="toolbar">
        <label>
          Revisas como{" "}
          <input
            value={reviewer}
            placeholder="tu nombre"
            maxLength={100}
            onChange={(e) => {
              setReviewer(e.target.value);
              localStorage.setItem("social-pilot.reviewer", e.target.value);
            }}
          />
        </label>
        <NewDraft onCreated={reload} />
      </section>
      <p className="muted explain">
        Lee el texto completo antes de decidir. La franja de color es la huella del contenido: lo que apruebas es
        exactamente lo que se publicará, y si el texto cambiara después, la aprobación se rechaza.
      </p>
      <ErrorNote error={error} />
      {data && queue.length === 0 && (
        <Empty title="La cola está vacía">
          Cuando el asistente proponga una publicación, la verás aquí para aprobarla o rechazarla.
        </Empty>
      )}
      <div className="queue">
        {queue.map((a) => (
          <PostCard key={a.id} action={a} config={config} reviewer={reviewer} onChange={reload} />
        ))}
      </div>
    </>
  );
}

/* ---------- Publicaciones ---------- */

function PostsView() {
  const { data, error } = useLoad(api.actions);
  const history = (data ?? []).filter((a) => ["executed", "failed", "rejected", "expired"].includes(a.status));
  return (
    <>
      <ErrorNote error={error} />
      {data && history.length === 0 && (
        <Empty title="Aún no hay publicaciones">
          Las publicaciones aprobadas y publicadas, junto con las rechazadas o vencidas, quedan registradas aquí.
        </Empty>
      )}
      <ul className="history">
        {history.map((a) => (
          <li key={a.id} className={`status-${a.status}`}>
            <div className="history-head">
              <span className={`badge ${a.status}`}>{STATUS_LABEL[a.status]}</span>
              <span className="muted">{formatDate(a.executedAt ?? a.rejectedAt ?? a.createdAt)}</span>
            </div>
            <p className="post-text">{a.payload.text}</p>
            <div className="history-meta muted small">
              {a.approvedBy && <span>Aprobada por {a.approvedBy}</span>}
              {a.rejectedBy && <span>Rechazada por {a.rejectedBy}</span>}
              {a.result?.postUrn && (
                <span>
                  Publicada como <code>{a.result.postUrn}</code>
                </span>
              )}
              {a.error && <span className="error-text">Error: {a.error}</span>}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/* ---------- Conversaciones y perfil ---------- */

function ConversationsView() {
  const { data, error } = useLoad(() => api.drafts("message_reply"));
  return (
    <>
      <p className="muted explain">
        Respuestas que el asistente redactó para tus conversaciones. LinkedIn no permite leer ni enviar mensajes por
        su API para cuentas personales, así que cópialas y envíalas tú.
      </p>
      <ErrorNote error={error} />
      {data && data.length === 0 && (
        <Empty title="Sin conversaciones todavía">
          Cuando pidas al asistente que responda un mensaje, el borrador aparecerá aquí.
        </Empty>
      )}
      <div className="threads">
        {(data ?? []).map((d) =>
          d.kind === "message_reply" ? (
            <article key={d.id} className="thread">
              <header className="muted small">
                Conversación <code>{d.threadId}</code>, {formatDate(d.createdAt)}
              </header>
              <div className="bubble me">{d.draft}</div>
              <CopyButton text={d.draft} />
            </article>
          ) : null,
        )}
      </div>
    </>
  );
}

function ProfileView() {
  const { data, error } = useLoad(() => api.drafts("profile_update"));
  return (
    <>
      <p className="muted explain">
        Cambios de perfil que el asistente sugiere. Se aplican a mano en LinkedIn: la API oficial no permite editar
        el perfil.
      </p>
      <ErrorNote error={error} />
      {data && data.length === 0 && (
        <Empty title="Sin cambios sugeridos">
          Cuando el asistente proponga un nuevo titular, extracto o experiencia, lo verás aquí.
        </Empty>
      )}
      <div className="profile-list">
        {(data ?? []).map((d: Draft) =>
          d.kind === "profile_update" ? (
            <article key={d.id} className="profile-change">
              <header>
                <h3>{SECTION_LABEL[d.section]}</h3>
                <span className="muted small">{formatDate(d.createdAt)}</span>
              </header>
              <p className="post-text">{d.proposedText}</p>
              {d.rationale && <p className="muted small">Por qué: {d.rationale}</p>}
              <CopyButton text={d.proposedText} />
            </article>
          ) : null,
        )}
      </div>
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn ghost small"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copiado" : "Copiar texto"}
    </button>
  );
}

/* ---------- Auditoría y cupos ---------- */

function AuditList({ events }: { events: AuditEvent[] }) {
  return (
    <table className="audit">
      <thead>
        <tr>
          <th scope="col">Cuándo</th>
          <th scope="col">Qué pasó</th>
          <th scope="col">Tipo</th>
          <th scope="col">Detalle</th>
        </tr>
      </thead>
      <tbody>
        {events.map((e, i) => (
          <tr key={`${e.timestamp}-${i}`}>
            <td>{formatDate(e.timestamp)}</td>
            <td>
              <span className={`outcome ${e.outcome}`}>{OUTCOME_LABEL[e.outcome] ?? e.outcome}</span>
            </td>
            <td>{TYPE_LABEL[e.actionType] ?? e.actionType}</td>
            <td className="muted">{e.detail ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AuditView() {
  const { data, error } = useLoad(api.audit);
  return (
    <>
      <p className="muted explain">Registro que solo crece: cada borrador, decisión y publicación queda anotado y no se puede borrar desde aquí.</p>
      <ErrorNote error={error} />
      {data && data.length === 0 && <Empty title="El registro está vacío">Todavía no ocurrió nada.</Empty>}
      {data && data.length > 0 && <AuditList events={data} />}
    </>
  );
}

function QuotaView() {
  const { data, error } = useLoad<Quota>(api.quota);
  if (!data) return <ErrorNote error={error} />;
  return (
    <>
      <p className="muted explain">
        Límites diarios para {data.date}, hora de {data.timezone}. Se reinician a medianoche. Al llegar al límite,
        el asistente no puede crear más borradores de ese tipo hasta el día siguiente.
      </p>
      <div className="quota">
        {(Object.keys(data.limits) as (keyof Quota["limits"])[]).map((k) => {
          const pct = data.limits[k] === 0 ? 100 : Math.min(100, (data.used[k] / data.limits[k]) * 100);
          return (
            <div key={k} className="quota-row">
              <div className="quota-head">
                <span>{TYPE_LABEL[k]}</span>
                <span>
                  {data.used[k]} de {data.limits[k]}
                </span>
              </div>
              <div
                className={`bar ${pct >= 100 ? "full" : ""}`}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={data.limits[k]}
                aria-valuenow={data.used[k]}
                aria-label={TYPE_LABEL[k]}
              >
                <span style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/* ---------- App ---------- */

function TokenGate({ onSaved }: { onSaved: () => void }) {
  const [value, setValue] = useState(getToken());
  return (
    <form
      className="token-gate"
      onSubmit={(e) => {
        e.preventDefault();
        setToken(value.trim());
        onSaved();
      }}
    >
      <h2>Ingresa el token del dashboard</h2>
      <p className="muted">Es el valor de DASHBOARD_TOKEN configurado en el servidor.</p>
      <input type="password" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
      <button className="btn primary">Entrar</button>
    </form>
  );
}

export function App() {
  const [view, setView] = useState<View>(currentView);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [authError, setAuthError] = useState(false);
  const [pending, setPending] = useState(0);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const onHash = () => setView(currentView());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    api
      .config()
      .then((c) => {
        setConfig(c);
        setAuthError(false);
      })
      .catch((e) => setAuthError(e instanceof ApiError && e.status === 401));
  }, [attempt]);

  const refreshPending = useCallback(() => {
    api
      .actions("pending")
      .then((a) => setPending(a.length))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!config) return;
    refreshPending();
    const t = window.setInterval(refreshPending, 10000);
    return () => window.clearInterval(t);
  }, [config, view, refreshPending]);

  const go = (v: View) => {
    window.location.hash = `#/${v}`;
  };

  if (authError) return <TokenGate onSaved={() => setAttempt((n) => n + 1)} />;

  const title = VIEWS.find((v) => v.id === view)?.label ?? "";

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Secciones">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <strong>Social Pilot</strong>
            <span>LinkedIn</span>
          </div>
        </div>
        <ul>
          {VIEWS.map((v) => (
            <li key={v.id}>
              <a href={`#/${v.id}`} aria-current={view === v.id ? "page" : undefined}>
                {v.label}
                {v.id === "aprobaciones" && pending > 0 && <span className="count">{pending}</span>}
              </a>
            </li>
          ))}
        </ul>
        <p className={`publish-state ${config?.publishingEnabled ? "on" : "off"}`}>
          {config?.publishingEnabled ? "Conectado a LinkedIn" : "Publicación desactivada"}
        </p>
      </nav>
      <main>
        <h1>{title}</h1>
        {view === "resumen" && <OverviewView go={go} />}
        {view === "aprobaciones" && <ApprovalsView config={config} onChanged={refreshPending} />}
        {view === "publicaciones" && <PostsView />}
        {view === "conversaciones" && <ConversationsView />}
        {view === "perfil" && <ProfileView />}
        {view === "auditoria" && <AuditView />}
        {view === "cupos" && <QuotaView />}
        {view === "configuracion" && <SettingsView />}
      </main>
    </div>
  );
}
