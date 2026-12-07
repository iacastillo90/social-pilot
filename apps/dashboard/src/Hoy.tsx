import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, Copy, PenLine, Send, X } from "lucide-react";

import { api, getName, type Action, type AppConfig, type Draft, type PostPayload } from "./api";
import { Empty, ErrorNote, Loading, Pill, isExpiringSoon, timeLeft, useLoad, type ToastFn } from "./ui";

/*
 * Hoy: una sola bandeja con todo lo que espera una decisión del cliente.
 * Publicaciones para aprobar, respuestas para copiar y cambios de perfil para
 * aplicar a mano. Las decisiones se confirman después de 5 s, con Deshacer.
 */

const UNDO_MS = 5000;
const PREVIEW_CHARS = 210; // LinkedIn corta el texto en "…ver más" cerca de aquí.

const SECTION_LABEL: Record<string, string> = { headline: "Titular", about: "Acerca de", experience: "Experiencia" };
const TONE_LABEL: Record<string, string> = { warm: "Cálido", direct: "Directo", neutral: "Neutral" };
export const REJECT_REASONS = ["Muy largo", "No es mi tono", "Tema equivocado", "Tiene errores"];

type Filter = "todo" | "posts" | "replies" | "profile";

type Item =
  | { key: string; kind: "post"; at: string; action: Action }
  | { key: string; kind: "reply"; at: string; draft: Extract<Draft, { kind: "message_reply" }> }
  | { key: string; kind: "profile"; at: string; draft: Extract<Draft, { kind: "profile_update" }> };

function greeting(): string {
  const hr = new Date().getHours();
  return hr < 12 ? "Buenos días" : hr < 20 ? "Buenas tardes" : "Buenas noches";
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Iniciales para el avatar de la vista previa. */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "T").toUpperCase() + (parts[1]?.[0] ?? "").toUpperCase();
}

/* ================= tarjeta de publicación ================= */

function PostPreview({ action, name, editing, onSave, onCancel }: {
  action: Action;
  name: string;
  editing: boolean;
  onSave: (p: PostPayload) => Promise<void>;
  onCancel: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(action.payload.text);
  const [visibility, setVisibility] = useState(action.payload.visibility);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) {
      setText(action.payload.text);
      setVisibility(action.payload.visibility);
      area.current?.focus();
    }
  }, [editing, action.payload.text, action.payload.visibility]);

  const long = action.payload.text.length > PREVIEW_CHARS;
  const shown = open || !long ? action.payload.text : `${action.payload.text.slice(0, PREVIEW_CHARS).trimEnd()}…`;
  const changed = text.trim() !== action.payload.text || visibility !== action.payload.visibility;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onSave({ text: text.trim(), visibility });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="li">
      <div className="li-h">
        <span className="av" aria-hidden="true">{initials(name || "Tú")}</span>
        <span>
          <b>{name || "Tú"}</b>
          <small>
            {action.payload.visibility === "PUBLIC" ? "Visible para todos" : "Solo tus contactos"}
            {action.editedAt ? " · editada por ti" : ""}
          </small>
        </span>
      </div>
      {editing ? (
        <form className="li-edit" onSubmit={save}>
          <label className="sr" htmlFor={`edit-${action.id}`}>Texto de la publicación</label>
          <textarea
            id={`edit-${action.id}`}
            ref={area}
            value={text}
            maxLength={3000}
            rows={Math.min(14, Math.max(5, Math.ceil(text.length / 70)))}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onCancel();
            }}
          />
          <div className="draft-row">
            <select value={visibility} onChange={(e) => setVisibility(e.target.value as PostPayload["visibility"])} aria-label="Quién la ve">
              <option value="PUBLIC">Visible para todos</option>
              <option value="CONNECTIONS">Solo tus contactos</option>
            </select>
            <small className={`muted num ${text.length > PREVIEW_CHARS ? "" : "ok-hint"}`}>
              {text.length} / 3000{text.length > PREVIEW_CHARS ? " · se verá cortado con “ver más”" : ""}
            </small>
            <span className="grow" />
            <button type="button" className="btn ghost" onClick={onCancel}>Cancelar</button>
            <button className="btn primary" disabled={busy || !text.trim() || !changed}>
              {busy ? "Guardando…" : "Guardar cambios"}
            </button>
          </div>
        </form>
      ) : (
        <p className="li-t">
          {shown}
          {long && (
            <button type="button" className="li-more" onClick={() => setOpen(!open)}>
              {open ? "ver menos" : "ver más"}
            </button>
          )}
        </p>
      )}
    </div>
  );
}

function PostItem({ action, config, name, first, onDecide, onEdited, toast }: {
  action: Action;
  config: AppConfig | null;
  name: string;
  first: boolean;
  onDecide: (kind: "approve" | "reject" | "publish", reason?: string) => void;
  onEdited: () => void;
  toast: ToastFn;
}) {
  const [editing, setEditing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const publishing = Boolean(config?.publishingEnabled);
  const pending = action.status === "pending";

  useEffect(() => {
    if (!first || editing) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || t.closest("input, textarea, select, [contenteditable=true]")) return;
      const k = e.key.toLowerCase();
      if (pending && k === "a") onDecide("approve");
      if (pending && k === "e") {
        e.preventDefault();
        setEditing(true);
      }
      if (pending && k === "r") setRejecting(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [first, editing, pending, onDecide]);

  return (
    <article className={`inbox-card s-${action.status}`} aria-label="Publicación para LinkedIn">
      <header className="ic-h">
        <Pill tone={pending ? "person" : "info"}>{pending ? "Publicación para revisar" : "Aprobada, falta publicar"}</Pill>
        {isExpiringSoon(action.expiresAt) ? (
          <Pill tone="warn">{timeLeft(action.expiresAt)}</Pill>
        ) : (
          <small className="muted">{timeLeft(action.expiresAt)}</small>
        )}
      </header>
      <PostPreview
        action={action}
        name={name}
        editing={editing}
        onCancel={() => setEditing(false)}
        onSave={async (payload) => {
          try {
            await api.edit(action, payload, name || undefined);
            setEditing(false);
            toast("Cambios guardados. Ahora apruebas el texto nuevo.");
            onEdited();
          } catch (e) {
            toast((e as Error).message, { tone: "error" });
          }
        }}
      />
      {!editing && (
        <footer className="ic-a">
          {pending && !rejecting && (
            <>
              <button className="btn ghost danger" onClick={() => setRejecting(true)}>
                <X size={15} /> Rechazar
              </button>
              <button className="btn ghost" onClick={() => setEditing(true)}>
                <PenLine size={15} /> Editar
              </button>
              <span className="grow" />
              <button className="btn primary" onClick={() => onDecide(publishing ? "publish" : "approve")}>
                {publishing ? <Send size={15} /> : <Check size={15} />} {publishing ? "Aprobar y publicar" : "Aprobar"}
              </button>
            </>
          )}
          {pending && rejecting && (
            <div className="reasons" role="group" aria-label="¿Por qué la rechazas?">
              <span className="muted">¿Por qué no sirve?</span>
              {REJECT_REASONS.map((r) => (
                <button key={r} className="chip" onClick={() => onDecide("reject", r)}>
                  {r}
                </button>
              ))}
              <button className="chip" onClick={() => onDecide("reject")}>Sin motivo</button>
              <button className="link" onClick={() => setRejecting(false)}>Cancelar</button>
            </div>
          )}
          {action.status === "approved" &&
            (publishing ? (
              <>
                <span className="grow" />
                <button className="btn primary" onClick={() => onDecide("publish")}>
                  <Send size={15} /> Publicar ahora
                </button>
              </>
            ) : (
              <small className="muted">
                Se podrá publicar cuando conectes LinkedIn en <a className="link" href="#/ajustes/conexiones">Ajustes</a>.
              </small>
            ))}
        </footer>
      )}
    </article>
  );
}

/* ================= respuestas y perfil ================= */

function CopyButton({ text, toast }: { text: string; toast: ToastFn }) {
  return (
    <button
      className="btn ghost"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast("Texto copiado");
        } catch {
          toast("No se pudo copiar. Selecciona el texto y cópialo a mano.", { tone: "error" });
        }
      }}
    >
      <Copy size={15} /> Copiar
    </button>
  );
}

function ReplyItem({ draft, onDone, toast }: { draft: Extract<Draft, { kind: "message_reply" }>; onDone: () => void; toast: ToastFn }) {
  return (
    <article className="inbox-card s-reply" aria-label="Respuesta a un mensaje">
      <header className="ic-h">
        <Pill tone="info">Respuesta para enviar</Pill>
        {draft.tone && <small className="muted">Tono {TONE_LABEL[draft.tone]?.toLowerCase() ?? draft.tone}</small>}
      </header>
      <div className="bubble">{draft.draft}</div>
      <p className="ic-note">LinkedIn no deja enviar mensajes desde aquí: cópiala, envíala en LinkedIn y márcala como enviada.</p>
      <footer className="ic-a">
        <CopyButton text={draft.draft} toast={toast} />
        <span className="grow" />
        <button className="btn primary" onClick={onDone}>
          <Check size={15} /> Marcar como enviada
        </button>
      </footer>
    </article>
  );
}

function ProfileItem({ draft, onDone, toast }: { draft: Extract<Draft, { kind: "profile_update" }>; onDone: () => void; toast: ToastFn }) {
  return (
    <article className="inbox-card s-profile" aria-label="Cambio de perfil sugerido">
      <header className="ic-h">
        <Pill tone="ok">Cambio de perfil · {SECTION_LABEL[draft.section]}</Pill>
      </header>
      <p className="post-text">{draft.proposedText}</p>
      {draft.rationale && <p className="ic-note">Por qué: {draft.rationale}</p>}
      <footer className="ic-a">
        <CopyButton text={draft.proposedText} toast={toast} />
        <span className="grow" />
        <button className="btn primary" onClick={onDone}>
          <Check size={15} /> Marcar como aplicado
        </button>
      </footer>
    </article>
  );
}

/* ================= nuevo borrador ================= */

function NewDraft({ onCreated, onClose, toast }: { onCreated: () => void; onClose: () => void; toast: ToastFn }) {
  const [text, setText] = useState("");
  const [visibility, setVisibility] = useState<"PUBLIC" | "CONNECTIONS">("PUBLIC");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.createPost({ text: text.trim(), visibility });
      setText("");
      onCreated();
      onClose();
      toast("Publicación agregada a tu bandeja");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel draft-form" onSubmit={submit}>
      <label htmlFor="draft-text">
        <b>Escribe una publicación</b>
      </label>
      <textarea
        id="draft-text"
        value={text}
        maxLength={3000}
        rows={5}
        placeholder="¿Qué quieres contar hoy?"
        onChange={(e) => setText(e.target.value)}
        autoFocus
        required
      />
      <div className="draft-row">
        <select value={visibility} onChange={(e) => setVisibility(e.target.value as "PUBLIC" | "CONNECTIONS")} aria-label="Quién la ve">
          <option value="PUBLIC">Visible para todos</option>
          <option value="CONNECTIONS">Solo tus contactos</option>
        </select>
        <small className="muted num">{text.length} / 3000</small>
        <span className="grow" />
        <button type="button" className="btn ghost" onClick={onClose}>Cancelar</button>
        <button className="btn primary" disabled={busy || !text.trim()}>
          {busy ? "Agregando…" : "Agregar a la bandeja"}
        </button>
      </div>
      {error && <p className="form-err">{error}</p>}
    </form>
  );
}

/* ================= vista ================= */

export function HoyView({ config, onChanged, toast }: { config: AppConfig | null; onChanged: () => void; toast: ToastFn }) {
  const actions = useLoad(api.actions);
  const drafts = useLoad(() => api.drafts());
  const [filter, setFilter] = useState<Filter>("todo");
  const [writing, setWriting] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const timers = useRef(new Map<string, { timer: number; commit: () => Promise<void> }>());
  const name = getName();

  const reload = useCallback(() => {
    void actions.reload();
    void drafts.reload();
    onChanged();
  }, [actions, drafts, onChanged]);

  // Si se sale de Hoy con una decisión en espera, se confirma: era la intención.
  useEffect(() => {
    const pendingTimers = timers.current;
    return () => {
      for (const { timer, commit } of pendingTimers.values()) {
        window.clearTimeout(timer);
        void commit();
      }
      pendingTimers.clear();
    };
  }, []);

  const items = useMemo<Item[]>(() => {
    const list: Item[] = [];
    for (const a of actions.data ?? []) {
      if (a.type === "publish_post" && (a.status === "pending" || a.status === "approved")) {
        list.push({ key: `a:${a.id}`, kind: "post", at: a.createdAt, action: a });
      }
    }
    for (const d of drafts.data ?? []) {
      if (d.doneAt) continue;
      if (d.kind === "message_reply") list.push({ key: `d:${d.id}`, kind: "reply", at: d.createdAt, draft: d });
      else list.push({ key: `d:${d.id}`, kind: "profile", at: d.createdAt, draft: d });
    }
    // Lo que vence antes va primero; después, lo más antiguo.
    return list
      .filter((i) => !hidden.has(i.key))
      .sort((x, y) => {
        const ex = x.kind === "post" ? x.action.expiresAt : "9";
        const ey = y.kind === "post" ? y.action.expiresAt : "9";
        return ex.localeCompare(ey) || x.at.localeCompare(y.at);
      });
  }, [actions.data, drafts.data, hidden]);

  const counts = {
    todo: items.length,
    posts: items.filter((i) => i.kind === "post").length,
    replies: items.filter((i) => i.kind === "reply").length,
    profile: items.filter((i) => i.kind === "profile").length,
  };
  const shown = items.filter(
    (i) => filter === "todo" || (filter === "posts" && i.kind === "post") || (filter === "replies" && i.kind === "reply") || (filter === "profile" && i.kind === "profile"),
  );

  const publishedThisWeek = (actions.data ?? []).filter(
    (a) => a.status === "executed" && a.executedAt && Date.now() - new Date(a.executedAt).getTime() < 7 * 864e5,
  ).length;

  /** Oculta el elemento y confirma la decisión después de 5 s, salvo que se deshaga. */
  const later = useCallback(
    (key: string, message: string, commit: () => Promise<void>, undoNote = "Se deshizo.") => {
      setHidden((h) => new Set(h).add(key));
      const run = async () => {
        timers.current.delete(key);
        try {
          await commit();
        } catch (e) {
          toast((e as Error).message, { tone: "error", ms: 6000 });
        } finally {
          setHidden((h) => {
            const next = new Set(h);
            next.delete(key);
            return next;
          });
          reload();
        }
      };
      const timer = window.setTimeout(() => void run(), UNDO_MS);
      timers.current.set(key, { timer, commit: run });
      toast(message, {
        action: {
          label: "Deshacer",
          onClick: () => {
            const entry = timers.current.get(key);
            if (entry) window.clearTimeout(entry.timer);
            timers.current.delete(key);
            setHidden((h) => {
              const next = new Set(h);
              next.delete(key);
              return next;
            });
            toast(undoNote);
          },
        },
      });
    },
    [reload, toast],
  );

  const decide = (a: Action) => (kind: "approve" | "reject" | "publish", reason?: string) => {
    const who = name || undefined;
    if (kind === "reject") {
      later(`a:${a.id}`, reason ? `Rechazada: “${reason}”.` : "Rechazada.", async () => {
        await api.reject(a, who, reason);
      });
    } else if (kind === "approve") {
      later(`a:${a.id}`, "Aprobada.", async () => {
        await api.approve(a, who);
      });
    } else {
      later(`a:${a.id}`, "Se publicará en LinkedIn en 5 segundos.", async () => {
        const approved = a.status === "approved" ? a : await api.approve(a, who);
        await api.execute(approved);
        toast("Publicada en LinkedIn");
      });
    }
  };

  const finish = (d: Draft, message: string) => () =>
    later(`d:${d.id}`, message, async () => {
      await api.setDraftDone(d, true);
    });

  const error = actions.error ?? drafts.error;
  const loading = !actions.data || !drafts.data;
  const firstPost = shown.find((i) => i.kind === "post" && i.action.status === "pending")?.key;

  return (
    <div className="page narrow hoy">
      <header className="ph">
        <div>
          <h1>
            {greeting()}
            {name ? `, ${name.split(" ")[0]}` : ""}
          </h1>
          <p className="lede">
            {loading
              ? "Revisando lo que preparó el asistente…"
              : counts.todo === 0
                ? "No tienes nada pendiente."
                : `Te ${counts.todo === 1 ? "espera" : "esperan"} ${plural(counts.todo, "cosa", "cosas")}. Nada se publica sin tu aprobación.`}
            {publishedThisWeek > 0 && ` Esta semana publicaste ${plural(publishedThisWeek, "vez", "veces")}.`}
          </p>
        </div>
        {!writing && (
          <button className="btn ghost" onClick={() => setWriting(true)}>
            <PenLine size={15} /> Escribir una publicación
          </button>
        )}
      </header>

      {config && !config.publishingEnabled && (
        <div className="callout">
          <div>
            <b>LinkedIn no está conectado</b>
            <span>Puedes revisar y aprobar, pero nada se publicará hasta que lo conectes.</span>
          </div>
          <a className="btn ghost sm callout-btn" href="#/ajustes/conexiones">Conectar LinkedIn</a>
        </div>
      )}

      {writing && <NewDraft onCreated={reload} onClose={() => setWriting(false)} toast={toast} />}

      <ErrorNote error={error} onRetry={reload} />
      {loading && !error && <Loading label="Cargando tu bandeja" />}

      {!loading && counts.todo > 0 && (
        <div className="chips" role="group" aria-label="Mostrar">
          {(
            [
              ["todo", "Todo"],
              ["posts", "Publicaciones"],
              ["replies", "Respuestas"],
              ["profile", "Perfil"],
            ] as [Filter, string][]
          ).map(([k, label]) =>
            k === "todo" || counts[k] > 0 ? (
              <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
                {label} <span className="num">{counts[k]}</span>
              </button>
            ) : null,
          )}
        </div>
      )}

      {!loading && counts.todo === 0 && !writing && (
        <div className="panel">
          <Empty
            title="Todo al día"
            action={
              <button className="btn primary" onClick={() => setWriting(true)}>
                <PenLine size={15} /> Escribir una publicación
              </button>
            }
          >
            Cuando el asistente prepare una publicación, una respuesta o un cambio de perfil, aparecerá aquí.
          </Empty>
        </div>
      )}

      <div className="inbox">
        {shown.map((i) =>
          i.kind === "post" ? (
            <PostItem
              key={i.key}
              action={i.action}
              config={config}
              name={name}
              first={i.key === firstPost}
              onDecide={decide(i.action)}
              onEdited={reload}
              toast={toast}
            />
          ) : i.kind === "reply" ? (
            <ReplyItem key={i.key} draft={i.draft} onDone={finish(i.draft, "Marcada como enviada.")} toast={toast} />
          ) : (
            <ProfileItem key={i.key} draft={i.draft} onDone={finish(i.draft, "Marcado como aplicado.")} toast={toast} />
          ),
        )}
      </div>

      {firstPost && (
        <p className="kbd-hint muted">
          Atajos para la primera publicación: <kbd>A</kbd> aprobar, <kbd>E</kbd> editar, <kbd>R</kbd> rechazar.
        </p>
      )}
    </div>
  );
}
