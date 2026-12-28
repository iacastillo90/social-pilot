import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import PostalMime from "postal-mime";

import {
  NotSentError,
  EMAIL_CONNECTOR,
  EMAIL_SEND_TOOL,
  emailHtmlToText,
  PublishError,
  UncertainResultError,
  type ConnectorCallPayload,
  type InboundMessageInput,
} from "@social-pilot/core";

/**
 * Correo por IMAP (leer) y SMTP (enviar), detrás de dos interfaces chicas para
 * que la bandeja no sepa de qué servidor se trata. En las pruebas y en
 * `sim:inbox` el servidor es GreenMail local; pasar a uno real es solo
 * configuración (ver docs/CREDENCIALES.md).
 *
 * Leer no marca nada como leído ni borra: abre la casilla en solo lectura.
 */

export type MailServer = { host: string; port: number; secure: boolean; user: string; pass: string };

export type EmailAccountConfig = {
  imap: MailServer;
  smtp: MailServer;
  /** Dirección del remitente al enviar. */
  from: string;
  mailbox?: string;
  /** Tope de mensajes por lectura (por defecto 50). */
  batch?: number;
  /**
   * En la primera lectura (o si el servidor renumeró), empieza por lo recibido en
   * estos últimos días en vez de por el correo más viejo de la casilla.
   */
  firstSyncDays?: number;
  /** Solo para el servidor simulado sin TLS: permite credenciales en texto plano. */
  allowInsecure?: boolean;
};

export type FetchResult = { messages: InboundMessageInput[]; cursor: string };

export interface EmailSource {
  /** Lo que llegó después de `cursor` (`<uidValidity>:<último uid>`), y el cursor nuevo. */
  fetchNew(cursor?: string): Promise<FetchResult>;
}

export type OutgoingEmail = {
  to: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string[];
};

export interface EmailSender {
  send(mail: OutgoingEmail): Promise<{ messageId: string }>;
}

const MAX_BYTES = 5 * 1024 * 1024;
/** Largo máximo de un id de mensaje en la bandeja. */
const MAX_ID = 998;

type ParsedAddress = { name: string; address?: string | undefined; group?: Array<{ name: string; address: string }> | undefined };

function addresses(list: readonly ParsedAddress[] | undefined): Array<{ address: string; name?: string }> {
  return (list ?? []).flatMap((a) => (a.group ?? [a]).flatMap((m) => (m.address ? [{ address: m.address.toLowerCase(), ...(m.name ? { name: m.name } : {}) }] : [])));
}

/**
 * Pasa un correo crudo (RFC 822) a mensaje de la bandeja. Usa postal-mime, que no
 * interpreta el HTML: el paso a texto es `emailHtmlToText`, que deja a la vista lo escondido.
 */
export async function parseRawEmail(raw: Buffer, fallbackId: string, receivedAt?: Date): Promise<InboundMessageInput | undefined> {
  const mail = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const from = addresses(mail.from ? [mail.from] : undefined)[0];
  if (!from) return undefined;
  const text = (mail.text && mail.text.trim()) || (mail.html ? emailHtmlToText(mail.html) : "");
  const references = (mail.references ?? "").split(/\s+/).filter(Boolean);
  const messageId = mail.messageId && mail.messageId.length <= MAX_ID ? mail.messageId : fallbackId;
  const sent = mail.date && Number.isFinite(Date.parse(mail.date)) ? new Date(mail.date) : undefined;
  // La bandeja rechaza lo que pasa sus topes: se recorta aquí para no perder el correo entero.
  const name = from.name?.slice(0, 200);
  const threadId = references[0] ?? mail.inReplyTo ?? messageId;
  return {
    channel: "email",
    externalId: messageId,
    from: { address: from.address, ...(name ? { name } : {}) },
    to: addresses(mail.to).map((a) => a.address).filter((a) => a.length <= 320).slice(0, 100),
    threadId: threadId.length <= MAX_ID ? threadId : messageId,
    ...(mail.subject ? { subject: mail.subject.slice(0, 998) } : {}),
    text: text.slice(0, 20_000),
    attachments: mail.attachments.slice(0, 50).map((a) => ({
      name: (a.filename ?? "adjunto").slice(0, 255),
      mimeType: a.mimeType.slice(0, 127),
      size: typeof a.content === "string" ? Buffer.byteLength(a.content) : a.content.byteLength,
    })),
    // Manda la fecha de llegada al servidor: `Date` la escribe quien envía, y con una vieja la retención borraría el correo.
    receivedAt: (receivedAt ?? sent ?? new Date()).toISOString(),
  };
}

export function createImapSource(config: EmailAccountConfig): EmailSource {
  return {
    async fetchNew(cursor) {
      const client = new ImapFlow({
        host: config.imap.host,
        port: config.imap.port,
        secure: config.imap.secure,
        auth: { user: config.imap.user, pass: config.imap.pass },
        logger: false,
        // Sin TLS directo, STARTTLS es obligatorio: si el servidor no lo ofrece, no se manda la clave.
        ...(config.allowInsecure ? { doSTARTTLS: false } : config.imap.secure ? {} : { doSTARTTLS: true }),
      });
      await client.connect();
      try {
        const box = await client.mailboxOpen(config.mailbox ?? "INBOX", { readOnly: true });
        const validity = String(box.uidValidity);
        const [prevValidity, prevUid] = (cursor ?? "").split(":");
        // Si cambió la validez de los uid, el servidor renumeró: se lee todo y la bandeja deduplica.
        let from = prevValidity === validity ? Number(prevUid) + 1 : 1;
        let range = `${from}:*`;
        if (prevValidity !== validity && config.firstSyncDays && box.exists > 0) {
          const since = new Date(Date.now() - config.firstSyncDays * 86_400_000);
          const recent = await client.search({ since }, { uid: true });
          const uids = (Array.isArray(recent) ? recent : []).sort((a, b) => a - b);
          // Nada reciente: se arranca después del último, para traer solo lo que llegue.
          from = uids.length ? uids[0]! : Number(box.uidNext ?? 1);
          range = uids.length ? uids.slice(0, config.batch ?? 50).join(",") : `${from}:*`;
        }
        const messages: InboundMessageInput[] = [];
        let last = prevValidity === validity ? Number(prevUid) : from - 1;
        if (box.exists > 0) {
          for await (const msg of client.fetch(range, { uid: true, source: true, internalDate: true, size: true }, { uid: true })) {
            if (msg.uid < from) continue; // "n:*" devuelve el último aunque sea menor
            last = Math.max(last, msg.uid);
            if (!msg.source || (msg.size ?? 0) > MAX_BYTES) continue;
            const internal = msg.internalDate instanceof Date ? msg.internalDate : undefined;
            // Un correo que no se puede leer (por ejemplo, con partes anidadas sin fin) se saltea: no traba a los demás.
            const parsed = await parseRawEmail(msg.source, `uid-${validity}-${msg.uid}@imap`, internal).catch(() => undefined);
            if (parsed) messages.push(parsed);
            if (messages.length >= (config.batch ?? 50)) break;
          }
        }
        return { messages, cursor: `${validity}:${last}` };
      } finally {
        await client.logout().catch(() => undefined);
      }
    },
  };
}

export function createSmtpSender(config: EmailAccountConfig): EmailSender {
  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.smtp.user, pass: config.smtp.pass },
    ...(config.allowInsecure ? { ignoreTLS: true } : { requireTLS: !config.smtp.secure }),
  });
  return {
    async send(mail) {
      const info = await transport.sendMail({
        from: config.from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
        ...(mail.references?.length ? { references: mail.references } : {}),
      });
      return { messageId: info.messageId };
    },
  };
}

/**
 * Errores que garantizan que el correo no salió: ocurren antes de mandar el mensaje.
 * `ECONNECTION` no está: nodemailer también lo usa si el servidor corta después de recibirlo.
 */
const NOT_SENT = new Set(["EDNS", "EAUTH", "EENVELOPE", "ETLS", "EREQUIRETLS"]);

/** Si seguro no salió y, en ese caso, si la falla es pasajera. Undefined: no se sabe. */
function notSent(error: unknown): { retryable: boolean } | undefined {
  const { code, originalCode, syscall } = error as { code?: unknown; originalCode?: unknown; syscall?: unknown };
  // No se llegó a abrir la conexión. Nodemailer pone ESOCKET o EDNS y deja el del sistema en `originalCode`.
  if (syscall === "connect") return { retryable: true };
  if (typeof code !== "string" || !NOT_SENT.has(code)) return undefined;
  // Un DNS que no responde se arregla solo; un nombre que no existe, no.
  return { retryable: originalCode === "EAI_AGAIN" };
}

/**
 * Ejecuta la acción aprobada "Correo · responder" (`queueEmailReply` en core). Si el
 * servidor se corta después de recibir el mensaje, el resultado es incierto y no se
 * reintenta: puede haber salido.
 */
export function createEmailReplyExecutor(sender: EmailSender): (payload: ConnectorCallPayload) => Promise<{ text: string }> {
  return async (payload) => {
    if (payload.connector !== EMAIL_CONNECTOR || payload.tool !== EMAIL_SEND_TOOL) throw new PublishError(`El correo no ejecuta ${payload.connector}/${payload.tool}`);
    const { to, subject, text, inReplyTo, references } = payload.args as { to?: unknown; subject?: unknown; text?: unknown; inReplyTo?: unknown; references?: unknown };
    if (!Array.isArray(to) || to.some((a) => typeof a !== "string") || typeof subject !== "string" || typeof text !== "string") {
      throw new PublishError("La respuesta de correo está incompleta");
    }
    try {
      const sent = await sender.send({
        to: to as string[],
        subject,
        text,
        ...(typeof inReplyTo === "string" ? { inReplyTo } : {}),
        ...(Array.isArray(references) ? { references: references.filter((r): r is string => typeof r === "string") } : {}),
      });
      return { text: `Enviado a ${(to as string[]).join(", ")} (${sent.messageId}).` };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const known = notSent(error);
      if (known) throw new NotSentError(`No se envió el correo: ${message}`, known.retryable);
      throw new UncertainResultError(`No sé si salió el correo: ${message}`);
    }
  };
}

/**
 * Cuenta de correo desde el entorno (docs/CREDENCIALES.md). Undefined si no hay nada;
 * `error` si está a medias. Por defecto IMAP 993 y SMTP 465, los dos con TLS.
 */
export function emailAccountFromEnv(env: NodeJS.ProcessEnv = process.env): { config: EmailAccountConfig } | { error: string } | undefined {
  const names = ["EMAIL_IMAP_HOST", "EMAIL_SMTP_HOST", "EMAIL_USER", "EMAIL_PASSWORD"] as const;
  const present = names.filter((n) => env[n]?.trim());
  if (present.length === 0) return undefined;
  const missing = names.filter((n) => !env[n]?.trim());
  if (missing.length) return { error: `Falta ${missing.join(", ")} para el correo.` };
  const insecure = env.EMAIL_ALLOW_INSECURE === "true";
  if (insecure && env.NODE_ENV === "production") return { error: "EMAIL_ALLOW_INSECURE no se acepta en producción." };
  const port = (name: string, fallback: number) => {
    const value = Number(env[name] ?? fallback);
    return Number.isInteger(value) && value > 0 && value < 65536 ? value : NaN;
  };
  const imapPort = port("EMAIL_IMAP_PORT", 993);
  const smtpPort = port("EMAIL_SMTP_PORT", 465);
  if (Number.isNaN(imapPort) || Number.isNaN(smtpPort)) return { error: "EMAIL_IMAP_PORT o EMAIL_SMTP_PORT no es un puerto." };
  const user = env.EMAIL_USER!.trim();
  const pass = env.EMAIL_PASSWORD!;
  return {
    config: {
      imap: { host: env.EMAIL_IMAP_HOST!.trim(), port: imapPort, secure: !insecure && env.EMAIL_IMAP_SECURE !== "false", user, pass },
      smtp: { host: env.EMAIL_SMTP_HOST!.trim(), port: smtpPort, secure: !insecure && env.EMAIL_SMTP_SECURE !== "false", user, pass },
      from: env.EMAIL_FROM?.trim() || user,
      ...(insecure ? { allowInsecure: true } : {}),
    },
  };
}
