import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CalendarClock, Check, CircleCheck, Circle, Copy, ExternalLink, PenLine, Send, X } from "lucide-react";

import { api, getName, type Action, type AppConfig, type Draft, type MediaAsset, type PostPayload, type SocialNetwork } from "./api";
import { NETWORK_LABEL, POST_NETWORKS, TEXT_LIMIT, mediaHint, networkOf, networkReady, type PostNetwork } from "./networks";
import {
  Empty,
  ErrorNote,
  Loading,
  Pill,
  formatWhen,
  isExpiringSoon,
  scheduleSuggestions,
  timeLeft,
  toLocalInput,
  useLoad,
  type ToastFn,
} from "./ui";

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
type Decision = "approve" | "reject" | "publish" | "schedule";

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
  const [imageMediaId, setImageMediaId] = useState<string | null>(action.payload.imageMediaId ?? null);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) {
      setText(action.payload.text);
      setVisibility(action.payload.visibility);
      setImageMediaId(action.payload.imageMediaId ?? null);
      area.current?.focus();
    }
  }, [editing, action.payload.text, action.payload.visibility, action.payload.imageMediaId]);

  const network = networkOf(action);
  const isMessage = action.type === "send_message";
  const limit = TEXT_LIMIT[network];
  const long = action.payload.text.length > PREVIEW_CHARS;
  const shown = open || !long ? action.payload.text : `${action.payload.text.slice(0, PREVIEW_CHARS).trimEnd()}…`;
  const changed =
    text.trim() !== action.payload.text ||
    visibility !== action.payload.visibility ||
    imageMediaId !== (action.payload.imageMediaId ?? null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onSave({ text: text.trim(), visibility, imageMediaId });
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
            {isMessage
              ? `Para +${action.payload.to ?? ""}`
              : network === "linkedin"
                ? action.payload.visibility === "PUBLIC"
                  ? "Visible para todos"
                  : "Solo tus contactos"
                : NETWORK_LABEL[network]}
            {action.payload.imageMediaId ? " · con imagen" : ""}
            {action.payload.videoMediaId ? " · con video" : ""}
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
            maxLength={limit}
            rows={Math.min(14, Math.max(5, Math.ceil(text.length / 70)))}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onCancel();
            }}
          />
          {imageMediaId && network !== "instagram" && (
            <div className="draft-row">
              <Pill tone="mute">Con imagen</Pill>
              <button type="button" className="link" onClick={() => setImageMediaId(null)}>Quitar imagen</button>
            </div>
          )}
          <div className="draft-row">
            {network === "linkedin" && (
              <select value={visibility} onChange={(e) => setVisibility(e.target.value as PostPayload["visibility"])} aria-label="Quién la ve">
                <option value="PUBLIC">Visible para todos</option>
                <option value="CONNECTIONS">Solo tus contactos</option>
              </select>
            )}
            <small className={`muted num ${text.length > PREVIEW_CHARS ? "" : "ok-hint"}`}>
              {text.length} / {limit}{text.length > PREVIEW_CHARS ? " · se verá cortado con “ver más”" : ""}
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

function SchedulePicker({ onPick, onCancel, publishing }: { onPick: (iso: string) => void; onCancel: () => void; publishing: boolean }) {
  const suggestions = scheduleSuggestions();
  const [custom, setCustom] = useState(toLocalInput(suggestions[0]?.at ?? new Date(Date.now() + 864e5)));
  const min = toLocalInput(new Date(Date.now() + 5 * 60000));
  const max = toLocalInput(new Date(Date.now() + 30 * 864e5));
  const customDate = new Date(custom);
  const valid = !Number.isNaN(customDate.getTime()) && customDate.getTime() > Date.now() + 60000 && customDate.getTime() < Date.now() + 30 * 864e5;
  return (
    <div className="schedule" role="group" aria-label="¿Cuándo la publico?">
      <span className="muted">¿Cuándo la publico?</span>
      {suggestions.map((s) => (
        <button key={s.label} className="chip" onClick={() => onPick(s.at.toISOString())}>
          {s.label}
        </button>
      ))}
      <label className="sr" htmlFor="schedule-at">Otra fecha y hora</label>
      <input id="schedule-at" type="datetime-local" value={custom} min={min} max={max} onChange={(e) => setCustom(e.target.value)} />
      <button className="btn primary sm" disabled={!valid} onClick={() => onPick(customDate.toISOString())}>
        Programar
      </button>
      <button className="link" onClick={onCancel}>Cancelar</button>
      {!publishing && <small className="muted schedule-note">Conecta LinkedIn antes de esa hora para que se publique.</small>}
    </div>
  );
}

function PostItem({ action, config, name, first, onDecide, onEdited, toast }: {
  action: Action;
  config: AppConfig | null;
  name: string;
  first: boolean;
  onDecide: (kind: Decision, extra?: string) => void;
  onEdited: () => void;
  toast: ToastFn;
}) {
  const [editing, setEditing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const network = networkOf(action);
  const label = NETWORK_LABEL[network];
  const isMessage = action.type === "send_message";
  const publishing = networkReady(config, network);
  const pending = action.status === "pending";

  useEffect(() => {
    if (!first || editing) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || t.closest("input, textarea, select, [contenteditable=true]")) return;
      const k = e.key.toLowerCase();
      if (pending && k === "a") onDecide("approve");
      if (pending && !isMessage && k === "e") {
        e.preventDefault();
        setEditing(true);
      }
      if (pending && k === "r") setRejecting(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [first, editing, pending, isMessage, onDecide]);

  return (
    <article className={`inbox-card s-${action.status}`} aria-label={`${isMessage ? "Mensaje de" : "Publicación para"} ${label}`}>
      <header className="ic-h">
        <Pill tone={pending ? "person" : "info"}>
          {pending ? (isMessage ? "Mensaje para revisar" : "Publicación para revisar") : isMessage ? "Aprobado, falta enviar" : "Aprobada, falta publicar"}
        </Pill>
        <Pill tone="mute">{label}</Pill>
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
          {pending && scheduling && (
            <SchedulePicker publishing={publishing} onCancel={() => setScheduling(false)} onPick={(iso) => onDecide("schedule", iso)} />
          )}
          {pending && !rejecting && !scheduling && (
            <>
              <button className="btn ghost danger" onClick={() => setRejecting(true)}>
                <X size={15} /> Rechazar
              </button>
              {!isMessage && (
                <button className="btn ghost" onClick={() => setEditing(true)}>
                  <PenLine size={15} /> Editar
                </button>
              )}
              <span className="grow" />
              <button className="btn ghost" onClick={() => setScheduling(true)}>
                <CalendarClock size={15} /> Programar
              </button>
              <button className="btn primary" onClick={() => onDecide(publishing ? "publish" : "approve")}>
                {publishing ? <Send size={15} /> : <Check size={15} />}{" "}
                {publishing ? (isMessage ? "Aprobar y enviar" : "Aprobar y publicar") : "Aprobar"}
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
                  <Send size={15} /> {isMessage ? "Enviar ahora" : "Publicar ahora"}
                </button>
              </>
            ) : (
              <small className="muted">
                Se podrá {isMessage ? "enviar" : "publicar"} cuando conectes {label} en <a className="link" href="#/ajustes/conexiones">Ajustes</a>.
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
        <Pill tone="info">{draft.contactName ? `Respuesta para ${draft.contactName}` : "Respuesta para enviar"}</Pill>
        {draft.tone && <small className="muted">Tono {TONE_LABEL[draft.tone]?.toLowerCase() ?? draft.tone}</small>}
      </header>
      {draft.receivedMessage && (
        <div className="bubble in" aria-label="Mensaje recibido">
          <small>{draft.contactName ?? "Te escribieron"}</small>
          {draft.receivedMessage}
        </div>
      )}
      <div className="bubble me" aria-label="Respuesta sugerida">{draft.draft}</div>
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
      {draft.currentText ? (
        <div className="compare">
          <div>
            <small>Hoy en tu perfil</small>
            <p>{draft.currentText}</p>
          </div>
          <div className="new">
            <small>Propuesto</small>
            <p>{draft.proposedText}</p>
          </div>
        </div>
      ) : (
        <p className="post-text">{draft.proposedText}</p>
      )}
      {draft.rationale && <p className="ic-note">Por qué: {draft.rationale}</p>}
      <footer className="ic-a">
        <CopyButton text={draft.proposedText} toast={toast} />
        <a className="btn ghost" href="https://www.linkedin.com/in/me/" target="_blank" rel="noreferrer">
          <ExternalLink size={15} /> Abrir mi perfil
        </a>
        <span className="grow" />
        <button className="btn primary" onClick={onDone}>
          <Check size={15} /> Marcar como aplicado
        </button>
      </footer>
    </article>
  );
}

/* ================= nuevo borrador ================= */

type DraftTarget = PostNetwork | "whatsapp";

function NewDraft({ config, onCreated, onClose, toast }: { config: AppConfig | null; onCreated: () => void; onClose: () => void; toast: ToastFn }) {
  const [target, setTarget] = useState<DraftTarget>("linkedin");
  const [text, setText] = useState("");
  const [to, setTo] = useState("");
  const [visibility, setVisibility] = useState<"PUBLIC" | "CONNECTIONS">("PUBLIC");
  const [imageMediaId, setImageMediaId] = useState<string | null>(null);
  const [videoMediaId, setVideoMediaId] = useState<string | null>(null);
  const [images, setImages] = useState<MediaAsset[]>([]);
  const [videos, setVideos] = useState<MediaAsset[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.media
      .list("post_image")
      .then((r) => setImages(r.assets))
      .catch(() => setImages([]));
    api.media
      .list("post_video")
      .then((r) => setVideos(r.assets))
      .catch(() => setVideos([]));
  }, []);

  const limit = TEXT_LIMIT[target];
  const isMessage = target === "whatsapp";
  const hint = isMessage ? undefined : mediaHint(target);
  const missingMedia = (target === "instagram" && !imageMediaId) || (target === "tiktok" && !videoMediaId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (isMessage) {
        await api.createMessage(to.trim(), text.trim());
      } else {
        await api.createPost({
          text: text.trim(),
          visibility,
          ...(target !== "linkedin" ? { network: target } : {}),
          ...(target !== "tiktok" && imageMediaId ? { imageMediaId } : {}),
          ...(target === "tiktok" && videoMediaId ? { videoMediaId } : {}),
        });
      }
      setText("");
      onCreated();
      onClose();
      toast(isMessage ? "Mensaje agregado a tu bandeja" : "Publicación agregada a tu bandeja");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel draft-form" onSubmit={submit}>
      <div className="draft-row">
        <label htmlFor="draft-text">
          <b>{isMessage ? "Escribe un mensaje" : "Escribe una publicación"}</b>
        </label>
        <span className="grow" />
        <label className="sr" htmlFor="draft-network">Red</label>
        <select id="draft-network" value={target} onChange={(e) => setTarget(e.target.value as DraftTarget)}>
          {[...POST_NETWORKS, "whatsapp" as const].map((n) => (
            <option key={n} value={n}>
              {NETWORK_LABEL[n]}
              {networkReady(config, n) ? "" : " (sin conectar)"}
            </option>
          ))}
        </select>
      </div>
      {isMessage && (
        <>
          <label className="sr" htmlFor="draft-to">Número de WhatsApp</label>
          <input
            id="draft-to"
            inputMode="tel"
            value={to}
            placeholder="Número con código de país, por ejemplo +56 9 1234 5678"
            onChange={(e) => setTo(e.target.value)}
            required
          />
        </>
      )}
      <textarea
        id="draft-text"
        value={text}
        maxLength={limit}
        rows={5}
        placeholder={isMessage ? "¿Qué quieres decir?" : "¿Qué quieres contar hoy?"}
        onChange={(e) => setText(e.target.value)}
        autoFocus
        required
      />
      <div className="draft-row">
        {target === "linkedin" && (
          <select value={visibility} onChange={(e) => setVisibility(e.target.value as "PUBLIC" | "CONNECTIONS")} aria-label="Quién la ve">
            <option value="PUBLIC">Visible para todos</option>
            <option value="CONNECTIONS">Solo tus contactos</option>
          </select>
        )}
        {!isMessage && target !== "tiktok" && (
          <>
            <label className="sr" htmlFor="draft-image">Imagen</label>
            <select id="draft-image" value={imageMediaId ?? ""} onChange={(e) => setImageMediaId(e.target.value || null)} disabled={images.length === 0}>
              <option value="">{images.length === 0 ? "Sin imágenes subidas" : target === "instagram" ? "Elige una imagen" : "Sin imagen"}</option>
              {images.map((img) => (
                <option key={img.id} value={img.id}>{img.filename}</option>
              ))}
            </select>
          </>
        )}
        {target === "tiktok" && (
          <>
            <label className="sr" htmlFor="draft-video">Video</label>
            <select id="draft-video" value={videoMediaId ?? ""} onChange={(e) => setVideoMediaId(e.target.value || null)} disabled={videos.length === 0}>
              <option value="">{videos.length === 0 ? "Sin videos subidos" : "Elige un video"}</option>
              {videos.map((v) => (
                <option key={v.id} value={v.id}>{v.filename}</option>
              ))}
            </select>
          </>
        )}
        <small className="muted num">
          {text.length} / {limit}
        </small>
        <span className="grow" />
        <button type="button" className="btn ghost" onClick={onClose}>Cancelar</button>
        <button className="btn primary" disabled={busy || !text.trim() || missingMedia || (isMessage && !to.trim())}>
          {busy ? "Agregando…" : "Agregar a la bandeja"}
        </button>
      </div>
      {hint && missingMedia && (
        <p className="muted">
          {hint} Súbela en <a className="link" href="#/perfil">Perfil</a>, sección Materiales.
        </p>
      )}
      {error && <p className="form-err">{error}</p>}
    </form>
  );
}

/* ================= primera vez ================= */

const GUIDE_KEY = "social-pilot.guide-hidden";

function readGuideHidden(): boolean {
  try {
    return localStorage.getItem(GUIDE_KEY) === "1";
  } catch {
    return false;
  }
}

function guideSteps(config: AppConfig | null, name: string, decidedOnce: boolean) {
  return [
    { done: Boolean(name), label: "Dinos tu nombre", hint: "Para saludarte y firmar tus aprobaciones.", href: "#/ajustes/general" },
    { done: Boolean(config?.publishingEnabled), label: "Conecta LinkedIn", hint: "Para publicar lo que apruebes.", href: "#/ajustes/conexiones" },
    { done: Boolean(config?.assistantConfigured), label: "Elige el asistente", hint: "El servicio que redacta por ti.", href: "#/ajustes/asistente" },
    { done: decidedOnce, label: "Revisa tu primera publicación", hint: "Apruébala, edítala o recházala aquí abajo.", href: undefined },
  ];
}

function Guide({ steps, onHide }: { steps: ReturnType<typeof guideSteps>; onHide: () => void }) {
  const done = steps.filter((s) => s.done).length;
  return (
    <section className="panel guide" aria-label="Primeros pasos">
      <div className="guide-h">
        <div>
          <h2>Primeros pasos</h2>
          <small className="muted">
            {done} de {steps.length} listos
          </small>
        </div>
        <button className="link" onClick={onHide}>
          Ocultar
        </button>
      </div>
      <span className="track" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done} aria-label="Primeros pasos">
        <i className="soft" style={{ width: `${(done / steps.length) * 100}%` }} />
      </span>
      <ol className="steps">
        {steps.map((s) => (
          <li key={s.label} className={s.done ? "done" : ""}>
            {s.done ? <CircleCheck size={18} aria-hidden="true" /> : <Circle size={18} aria-hidden="true" />}
            <span>
              {s.href && !s.done ? <a href={s.href}>{s.label}</a> : <b>{s.label}</b>}
              <small>{s.done ? "Listo" : s.hint}</small>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ================= vista ================= */

export function HoyView({ config, onChanged, toast }: { config: AppConfig | null; onChanged: () => void; toast: ToastFn }) {
  const actions = useLoad(api.actions);
  const drafts = useLoad(() => api.drafts());
  const [filter, setFilter] = useState<Filter>("todo");
  const [network, setNetwork] = useState<SocialNetwork | "todas">("todas");
  const [writing, setWriting] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [guideHidden, setGuideHidden] = useState(readGuideHidden);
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
      const queued = a.type === "publish_post" || a.type === "send_message";
      if (queued && (a.status === "pending" || (a.status === "approved" && !a.scheduledFor))) {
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
  // Redes presentes en la bandeja, en el orden de siempre, para filtrar por red.
  const networks = (["linkedin", "facebook", "instagram", "tiktok", "whatsapp"] as SocialNetwork[])
    .map((n) => ({ n, count: items.filter((i) => i.kind === "post" && networkOf(i.action) === n).length }))
    .filter((x) => x.count > 0);
  const shown = items.filter(
    (i) =>
      (filter === "todo" || (filter === "posts" && i.kind === "post") || (filter === "replies" && i.kind === "reply") || (filter === "profile" && i.kind === "profile")) &&
      (network === "todas" || (i.kind === "post" && networkOf(i.action) === network)),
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

  const decide = (a: Action) => (kind: Decision, extra?: string) => {
    const who = name || undefined;
    const reason = extra;
    if (kind === "schedule" && extra) {
      later(`a:${a.id}`, `Programada para ${formatWhen(extra)}.`, async () => {
        await api.approve(a, who, extra);
      });
    } else if (kind === "reject") {
      later(`a:${a.id}`, reason ? `Rechazada: “${reason}”.` : "Rechazada.", async () => {
        await api.reject(a, who, reason);
      });
    } else if (kind === "approve") {
      later(`a:${a.id}`, "Aprobada.", async () => {
        await api.approve(a, who);
      });
    } else {
      const label = NETWORK_LABEL[networkOf(a)];
      const isMessage = a.type === "send_message";
      later(`a:${a.id}`, isMessage ? `Se enviará por ${label} en 5 segundos.` : `Se publicará en ${label} en 5 segundos.`, async () => {
        const approved = a.status === "approved" ? a : await api.approve(a, who);
        await api.execute(approved);
        toast(isMessage ? `Enviado por ${label}` : `Publicada en ${label}`);
      });
    }
  };

  const finish = (d: Draft, message: string) => () =>
    later(`d:${d.id}`, message, async () => {
      await api.setDraftDone(d, true);
    });

  const decidedOnce = (actions.data ?? []).some((a) => a.approvedAt || a.rejectedAt);
  const steps = guideSteps(config, name, decidedOnce);
  const showGuide = Boolean(config) && !guideHidden && steps.some((st) => !st.done);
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

      {showGuide && (
        <Guide
          steps={steps}
          onHide={() => {
            setGuideHidden(true);
            try {
              localStorage.setItem(GUIDE_KEY, "1");
            } catch {
              /* sin almacenamiento */
            }
          }}
        />
      )}

      {config && !config.publishingEnabled && !Object.values(config.networks ?? {}).some(Boolean) && !showGuide && (
        <div className="callout">
          <div>
            <b>Ninguna red está conectada</b>
            <span>Puedes revisar y aprobar, pero nada se publicará hasta que conectes una.</span>
          </div>
          <a className="btn ghost sm callout-btn" href="#/ajustes/conexiones">Conectar una red</a>
        </div>
      )}

      {writing && <NewDraft config={config} onCreated={reload} onClose={() => setWriting(false)} toast={toast} />}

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

      {!loading && networks.length > 1 && (
        <div className="chips" role="group" aria-label="Red">
          <button className="chip" aria-pressed={network === "todas"} onClick={() => setNetwork("todas")}>
            Todas las redes
          </button>
          {networks.map(({ n, count }) => (
            <button key={n} className="chip" aria-pressed={network === n} onClick={() => setNetwork(n)}>
              {NETWORK_LABEL[n]} <span className="num">{count}</span>
            </button>
          ))}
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
