import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClock, Check, PenLine, Send, X } from "lucide-react";
import { api, type Action, type AppConfig, type PostPayload } from "../api";
import { NETWORK_LABEL, networkOf, networkReady, textLimit } from "../networks";
import { Pill, isExpiringSoon, scheduleSuggestions, timeLeft, toLocalInput, type ToastFn } from "../ui";
import { type Decision, PREVIEW_CHARS, REJECT_REASONS, initials } from "./common";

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
  const limit = textLimit(network, Boolean(imageMediaId));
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

export function PostItem({ action, config, name, first, onDecide, onEdited, toast }: {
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
      const typing = e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable=true]");
      if (e.metaKey || e.ctrlKey || e.altKey || typing) return;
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
