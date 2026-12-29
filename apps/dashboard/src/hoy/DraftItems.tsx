import { Check, Copy, ExternalLink } from "lucide-react";
import type { Draft, WhatsAppDraft } from "../api";
import { Pill, type ToastFn } from "../ui";
import { whatsappLink, whatsappRecipient } from "../whatsapp";
import { SECTION_LABEL, TONE_LABEL } from "./common";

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

export function ReplyItem({ draft, onDone, toast }: { draft: Extract<Draft, { kind: "message_reply" }>; onDone: () => void; toast: ToastFn }) {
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

/** Mensaje para el WhatsApp de la persona: se abre con el texto puesto y lo envía ella. */
export function WhatsAppItem({ draft, onDone, toast }: { draft: WhatsAppDraft; onDone: () => void; toast: ToastFn }) {
  const recipient = whatsappRecipient(draft);
  return (
    <article className="inbox-card s-reply" aria-label="Mensaje de WhatsApp">
      <header className="ic-h">
        <Pill tone="info">{recipient ? `WhatsApp para ${recipient}` : "WhatsApp"}</Pill>
        {draft.contactName && draft.to && <small className="muted num">+{draft.to}</small>}
      </header>
      <div className="bubble me" aria-label="Mensaje">{draft.draft}</div>
      <p className="ic-note">
        {draft.to ? "Se abre el chat con el texto puesto y tú presionas enviar." : "No tengo el número: WhatsApp te preguntará a quién enviarlo."}
      </p>
      <footer className="ic-a">
        <CopyButton text={draft.draft} toast={toast} />
        <span className="grow" />
        <button className="btn ghost" onClick={onDone}>
          <Check size={15} /> Marcar como enviado
        </button>
        <a className="btn primary" href={whatsappLink(draft)} target="_blank" rel="noreferrer">
          <ExternalLink size={15} /> Abrir en WhatsApp
        </a>
      </footer>
    </article>
  );
}

export function ProfileItem({ draft, onDone, toast }: { draft: Extract<Draft, { kind: "profile_update" }>; onDone: () => void; toast: ToastFn }) {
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
