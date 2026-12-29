import type { WhatsAppDraft } from "./api";

/** Enlace oficial que abre WhatsApp con el texto puesto. Sin número, WhatsApp pregunta a quién. */
export function whatsappLink(draft: Pick<WhatsAppDraft, "to" | "draft">): string {
  return `https://wa.me/${draft.to ?? ""}?text=${encodeURIComponent(draft.draft)}`;
}

export function whatsappRecipient(draft: Pick<WhatsAppDraft, "to" | "contactName">): string {
  return draft.contactName ?? (draft.to ? `+${draft.to}` : "");
}
