import { ImapFlow } from "imapflow";
import MailComposer from "nodemailer/lib/mail-composer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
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
  const messageId = mail.messageId ?? fallbackId;
  const sent = mail.date && Number.isFinite(Date.parse(mail.date)) ? new Date(mail.date) : undefined;
  return {
    channel: "email",
    externalId: messageId,
    from,
    to: addresses(mail.to).map((a) => a.address),
    threadId: references[0] ?? mail.inReplyTo ?? messageId,
    ...(mail.subject ? { subject: mail.subject.slice(0, 998) } : {}),
    text: text.slice(0, 20_000),
    attachments: mail.attachments.slice(0, 50).map((a) => ({
      name: (a.filename ?? "adjunto").slice(0, 255),
      mimeType: a.mimeType.slice(0, 127),
      size: typeof a.content === "string" ? Buffer.byteLength(a.content) : a.content.byteLength,
    })),
    receivedAt: (sent ?? receivedAt ?? new Date()).toISOString(),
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
        ...(config.allowInsecure ? { doSTARTTLS: false } : {}),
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
            const parsed = await parseRawEmail(msg.source, `uid-${validity}-${msg.uid}@imap`, internal);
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

/**
 * En qué paso de la conversación SMTP estaba el envío cuando falló. Antes de
 * `send`, el mensaje no salió; desde `send`, el servidor puede haberlo recibido
 * aunque no haya llegado su "250" (por ejemplo, si corta la conexión justo
 * después del punto final del DATA, nodemailer da el mismo `ECONNECTION` que si
 * no hubiera podido conectar).
 */
export type SmtpStage = "connect" | "send";

/** El paso en que falló un envío, si el error lo trae (lo pone `createSmtpSender`). */
export function smtpStageOf(error: unknown): SmtpStage | undefined {
  const stage = (error as { smtpStage?: unknown } | null)?.smtpStage;
  return stage === "connect" || stage === "send" ? stage : undefined;
}

export function createSmtpSender(config: EmailAccountConfig): EmailSender {
  return {
    async send(mail) {
      const message = new MailComposer({
        from: config.from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
        ...(mail.references?.length ? { references: mail.references } : {}),
      }).compile();
      const envelope = message.getEnvelope();
      const messageId = message.messageId();
      const connection = new SMTPConnection({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        ...(config.allowInsecure ? { ignoreTLS: true } : { requireTLS: !config.smtp.secure }),
      });
      // Un solo oyente de "error" para toda la conexión: rechaza el paso en curso.
      let failStep: ((error: Error) => void) | undefined;
      connection.on("error", (error: Error) => failStep?.(error));
      const step = (run: (done: (error?: Error | null) => void) => void) =>
        new Promise<void>((resolve, reject) => {
          failStep = reject;
          run((error) => (error ? reject(error) : resolve()));
        });
      let stage: SmtpStage = "connect";
      try {
        await step((done) => connection.connect(done));
        if ((connection as unknown as { allowsAuth?: boolean }).allowsAuth) {
          await step((done) => connection.login({ user: config.smtp.user, pass: config.smtp.pass }, done));
        }
        stage = "send";
        await step((done) => connection.send(envelope, message.createReadStream(), (error) => done(error)));
        return { messageId };
      } catch (error) {
        if (error && typeof error === "object") Object.assign(error, { smtpStage: stage });
        throw error;
      } finally {
        failStep = undefined;
        if (stage === "send") connection.quit();
        connection.close();
      }
    },
  };
}

/** Errores de conexión que garantizan que el correo no salió. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EAUTH", "EENVELOPE", "ECONNECTION"]);
/** De esos, los pasajeros: vale la pena reintentar (las credenciales o un destinatario malo, no). */
const TRANSIENT = new Set(["ECONNREFUSED", "EAI_AGAIN", "ECONNECTION"]);

/**
 * Si el error garantiza que el correo no salió. Una vez empezado el envío, solo
 * un destinatario rechazado lo garantiza. `ECONNECTION` (conexión cortada) solo
 * cuenta como "no salió" si se sabe que fue al conectar: sin saber el paso, puede
 * haber salido y reintentarlo lo mandaría dos veces.
 */
function notSent(code: string, stage: SmtpStage | undefined): boolean {
  if (stage === "send") return code === "EENVELOPE";
  if (code === "ECONNECTION") return stage === "connect";
  return NOT_SENT.has(code);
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
      const code = (error as { code?: unknown }).code;
      const message = error instanceof Error ? error.message : String(error);
      if (typeof code === "string" && notSent(code, smtpStageOf(error))) throw new NotSentError(`No se envió el correo: ${message}`, TRANSIENT.has(code));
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
