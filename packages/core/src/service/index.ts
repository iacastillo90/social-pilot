import { EXECUTING_TIMEOUT_MS, runsOnApproval, type ApprovalsStore, type DecisionOptions, type EditOptions, type PendingAction } from "../approvals/index.js";
import type { AuditLog, AuditOutcome } from "../audit/index.js";
import type { DraftLog, MessageReplyDraft, ProfileUpdateDraft, WhatsAppLinkDraft } from "../drafts/index.js";
import type { QuotaStore } from "../quota/index.js";
import { ActionNotFoundError, ActionStateError, NotSentError, PublishError, UncertainResultError, ValidationError } from "../errors.js";
import { summarizeConnectorCall, type ConnectorCallPayload } from "../connectors/index.js";
import { networkOf, postQuotaFor, type PostNetwork, type QuotaAction, type SocialNetwork } from "../types.js";

export type PostVisibility = "PUBLIC" | "CONNECTIONS";

/**
 * `imageMediaId` referencia un archivo subido al almacenamiento de medios
 * (`post_image`). Es opaco para el core: la capa que ejecuta lo resuelve a bytes.
 * `null` al editar quita la imagen de la publicación.
 */
export type PostPayload = {
  text: string;
  visibility: PostVisibility;
  imageMediaId?: string | null;
  /** Red donde se publica; sin red es LinkedIn (así quedan las publicaciones viejas). */
  network?: PostNetwork | undefined;
  /** Video subido al almacenamiento (`post_video`): obligatorio en TikTok. */
  videoMediaId?: string | null;
};

/**
 * Plantilla aprobada en WhatsApp Manager. Fuera de las 24 horas desde el último
 * mensaje de la persona, WhatsApp solo deja mandar una plantilla.
 */
export type WhatsAppTemplate = {
  /** Nombre como figura en WhatsApp Manager: minúsculas, números y guiones bajos. */
  name: string;
  /** Código del idioma aprobado, por ejemplo `es` o `es_AR`. */
  language: string;
  /** Valores de {{1}}, {{2}}… del cuerpo, en orden. */
  params: string[];
};

/**
 * Mensaje saliente por WhatsApp a un número (formato internacional, solo dígitos).
 * Con plantilla, `text` es la vista previa que ve quien aprueba; se envía la plantilla.
 */
export type MessagePayload = { network: "whatsapp"; to: string; text: string; template?: WhatsAppTemplate };

/** Lo que pide WhatsApp de una plantilla, para fallar al redactar y no al enviar. */
export function normalizeTemplate(template: WhatsAppTemplate): WhatsAppTemplate {
  const name = template.name.trim();
  const language = template.language.trim();
  if (!/^[a-z0-9_]{1,512}$/.test(name)) {
    throw new PostRuleError("El nombre de la plantilla va en minúsculas, números y guiones bajos, como en WhatsApp Manager");
  }
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language)) throw new PostRuleError("El idioma de la plantilla va como es, en o es_AR");
  if (template.params.length > 20) throw new PostRuleError("Una plantilla admite hasta 20 valores");
  const params = template.params.map((value) => value.trim());
  for (const value of params) {
    if (!value || value.length > 1024) throw new PostRuleError("Cada valor de la plantilla tiene que tener entre 1 y 1024 caracteres");
    if (/[\n\t]| {5,}/.test(value)) throw new PostRuleError("Un valor de la plantilla no puede llevar saltos de línea, tabulaciones ni más de 4 espacios seguidos");
  }
  return { name, language, params };
}

/** Vista previa en texto de una plantilla, para la bandeja, Telegram y la voz. */
export function templatePreview(template: WhatsAppTemplate): string {
  const values = template.params.length ? `: ${template.params.join(" · ")}` : "";
  return `Plantilla ${template.name} (${template.language})${values}`;
}

export class PostRuleError extends Error {
  override name = "PostRuleError";
}

/** Largo máximo del texto en cada red. */
export const POST_TEXT_LIMITS: Record<PostNetwork, number> = {
  linkedin: 3000,
  facebook: 5000,
  instagram: 2200,
  tiktok: 2200,
  telegram: 4096,
  bluesky: 3000, // además, 300 caracteres visibles: BLUESKY_MAX_GRAPHEMES
};

/** Bluesky cuenta lo que se ve: un emoji compuesto es un carácter. Aparte, 3000 bytes. */
export const BLUESKY_MAX_GRAPHEMES = 300;

/** Topes de cada red para una imagen, menores que los 20 MB del panel. */
export const BLUESKY_MAX_IMAGE_BYTES = 2_000_000;
export const TELEGRAM_MAX_PHOTO_BYTES = 10 * 1024 * 1024;

/** Error si la red no recibe una imagen de ese peso. Se avisa al crear el borrador, no al publicar. */
export function assertImageSize(network: PostNetwork, bytes: number): void {
  if (network === "bluesky" && bytes > BLUESKY_MAX_IMAGE_BYTES) throw new PostRuleError("Bluesky admite imágenes de hasta 2 MB: usa una más liviana");
  if (network === "telegram" && bytes > TELEGRAM_MAX_PHOTO_BYTES) throw new PostRuleError("Telegram admite fotos de hasta 10 MB: usa una más liviana");
}

function graphemes(text: string): number {
  return [...new Intl.Segmenter("es", { granularity: "grapheme" }).segment(text)].length;
}

/** Telegram admite menos texto cuando acompaña una foto. */
export const TELEGRAM_CAPTION_LIMIT = 1024;

function clean(id: string | null | undefined): string | undefined {
  return typeof id === "string" && id.trim() !== "" ? id.trim() : undefined;
}

/** Publicación tal como queda guardada en la cola (sin `network` para LinkedIn). */
export type StoredPostPayload = { text: string; visibility: PostVisibility; imageMediaId?: string; network?: PostNetwork; videoMediaId?: string };

/**
 * Forma guardada (y hasheada) de una publicación. LinkedIn no guarda `network`
 * para que el hash de las acciones anteriores no cambie.
 */
function storedPostPayload(payload: PostPayload): StoredPostPayload {
  const network = payload.network ?? "linkedin";
  const imageMediaId = clean(payload.imageMediaId);
  const videoMediaId = clean(payload.videoMediaId);
  const limit = POST_TEXT_LIMITS[network];
  if (payload.text.length > limit) throw new PostRuleError(`El texto para ${network} admite hasta ${limit} caracteres`);
  if (network === "instagram" && !imageMediaId) throw new PostRuleError("Instagram necesita una imagen");
  if (network === "telegram" && imageMediaId && payload.text.length > TELEGRAM_CAPTION_LIMIT) {
    throw new PostRuleError(`El texto de una foto en Telegram admite hasta ${TELEGRAM_CAPTION_LIMIT} caracteres`);
  }
  if (network === "bluesky" && (graphemes(payload.text) > BLUESKY_MAX_GRAPHEMES || Buffer.byteLength(payload.text) > limit)) {
    throw new PostRuleError(`El texto para Bluesky admite hasta ${BLUESKY_MAX_GRAPHEMES} caracteres`);
  }
  if (network === "tiktok" && !videoMediaId) throw new PostRuleError("TikTok necesita un video");
  if (network === "tiktok" && imageMediaId) throw new PostRuleError("TikTok publica video, no imágenes");
  if (network !== "tiktok" && videoMediaId) throw new PostRuleError(`${network} no publica video desde Social Pilot`);
  return {
    text: payload.text,
    visibility: payload.visibility,
    ...(imageMediaId ? { imageMediaId } : {}),
    ...(network !== "linkedin" ? { network } : {}),
    ...(videoMediaId ? { videoMediaId } : {}),
  };
}

/** Número de WhatsApp en formato internacional sin "+" ni espacios (8 a 15 dígitos). */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/[\s()+-]/g, "");
  if (!/^\d{8,15}$/.test(digits)) throw new PostRuleError("El número tiene que ir en formato internacional, por ejemplo 56912345678");
  return digits;
}

/** Imagen lista para publicar: bytes y MIME ya resueltos por la capa de medios. */
export type PostImage = { bytes: Uint8Array; contentType: string; altText?: string };

/** Lo único que el servicio necesita de un adapter: publicar por la API oficial. */
export interface PostPublisher {
  publishPost(input: PostPayload & { image?: PostImage }): Promise<{ postUrn: string }>;
}

/**
 * Publicador de otra red (Facebook, Instagram, TikTok, Telegram, Bluesky, WhatsApp). Recibe el
 * payload tal como quedó aprobado; quien lo arma resuelve los medios.
 */
export interface NetworkPublisher {
  publish(payload: StoredPostPayload | MessagePayload): Promise<{ externalId: string; url?: string }>;
  /**
   * Solo en redes que procesan el envío después de aceptarlo (TikTok): en qué quedó.
   * Únicamente consulta; nunca vuelve a publicar.
   */
  checkDelivery?(externalId: string): Promise<DeliveryCheck>;
}

export type DeliveryCheck = { state: "processing" | "published" } | { state: "rejected"; reason: string };

/** Pasado este tiempo sin una respuesta definitiva se deja de preguntar y queda sin confirmar. */
export const DELIVERY_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/** Cuánto esperar entre consultas: seguido al principio y cada vez menos, hasta una por hora. */
function deliveryWaitMs(ageMs: number): number {
  return Math.min(Math.max(ageMs / 10, 20_000), 60 * 60 * 1000);
}

export type ActionServiceDeps = {
  approvalsStore: ApprovalsStore;
  auditLog: AuditLog;
  quotaStore: QuotaStore;
  draftLog?: DraftLog | undefined;
  publisher?: PostPublisher | undefined;
  /**
   * Alternativa a `publisher`: se consulta en cada ejecución, para usar las
   * credenciales guardadas desde el dashboard sin reiniciar el proceso.
   */
  resolvePublisher?: (() => Promise<PostPublisher | undefined>) | undefined;
  /** Publicadores de las demás redes; undefined si la red no está conectada. */
  resolveNetworkPublisher?: ((network: Exclude<SocialNetwork, "linkedin">) => Promise<NetworkPublisher | undefined>) | undefined;
  /**
   * Ejecuta una llamada aprobada a la herramienta de un conector MCP. Sin esto
   * las llamadas quedan aprobadas pero no se pueden ejecutar desde este proceso.
   */
  executeConnectorCall?: ((payload: ConnectorCallPayload) => Promise<{ text: string }>) | undefined;
  /** Nombre del proceso que ejecuta; con él, `recoverOwn` reconoce al arrancar lo que dejó a medias. */
  owner?: string | undefined;
  /**
   * Esperas entre reintentos cuando el envío falló sin salir y la falla es pasajera
   * (`NotSentError` con `retryable`). Default: 1 s y 4 s (tres intentos en total).
   */
  retryDelaysMs?: readonly number[] | undefined;
};

/** Reintentos por defecto ante una falla pasajera que garantiza que nada salió. */
export const SAFE_RETRY_DELAYS_MS: readonly number[] = [1000, 4000];

/**
 * Cuánto vale un "aprobar y ejecutar" que nadie alcanzó a empezar. Si el servidor
 * estuvo caído más que esto, la acción sigue aprobada pero no sale sola: la
 * persona esperaba que saliera en el momento.
 */
export const EXECUTE_REQUEST_MAX_AGE_MS = 15 * 60 * 1000;

/** "Conector" propio del correo: lo ejecuta el emisor SMTP de la API, no un servidor MCP. */
export const EMAIL_CONNECTOR = "email";
export const EMAIL_SEND_TOOL = "email_send";
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export type EmailReplyInput = {
  to: string[];
  subject: string;
  text: string;
  inReplyTo?: string | undefined;
  references?: string[] | undefined;
};

/** Tope del resultado de un conector que queda guardado en la acción. */
export const CONNECTOR_RESULT_MAX_CHARS = 4000;

export class QuotaExceededError extends Error {
  constructor(action: string) {
    super(`Daily quota reached for ${action}. Try again tomorrow or raise the limit.`);
    this.name = "QuotaExceededError";
  }
}

/**
 * Reglas del flujo pending → approved → executed, compartidas por el servidor MCP,
 * la API del dashboard y la CLI. Ningún método aprueba por su cuenta: approve y
 * reject solo se exponen a superficies operadas por un humano.
 */
export class ActionService {
  constructor(private readonly deps: ActionServiceDeps) {}

  private async audit(
    action: Pick<PendingAction, "id" | "type">,
    outcome: AuditOutcome,
    detail?: string,
    actor?: string,
    reason?: string,
  ): Promise<void> {
    await this.deps.auditLog.append({
      timestamp: new Date().toISOString(),
      actionId: action.id,
      actionType: action.type,
      outcome,
      ...(detail ? { detail } : {}),
      ...(actor ? { actor } : {}),
      ...(reason ? { reason } : {}),
    });
  }

  async getPublisher(): Promise<PostPublisher | undefined> {
    return this.deps.publisher ?? (await this.deps.resolvePublisher?.());
  }

  async draftPost(payload: PostPayload): Promise<PendingAction> {
    const stored = storedPostPayload(payload);
    const quota = postQuotaFor(payload.network ?? "linkedin");
    if (!(await this.deps.quotaStore.check(quota))) {
      await this.audit({ id: "-", type: "publish_post" }, "blocked_quota", `draft_post blocked: daily quota reached (${quota})`);
      throw new QuotaExceededError(quota);
    }
    const action = await this.deps.approvalsStore.create({ type: "publish_post", payload: stored });
    await this.audit(action, "pending");
    return action;
  }

  /** Mensaje de WhatsApp que espera aprobación; el cupo se consume al enviarlo. */
  async draftMessage(input: { to: string; text?: string | undefined; template?: WhatsAppTemplate | undefined }): Promise<PendingAction> {
    if (input.template && input.text?.trim()) throw new PostRuleError("Usa texto o una plantilla, no los dos");
    const template = input.template ? normalizeTemplate(input.template) : undefined;
    const text = template ? templatePreview(template) : (input.text ?? "").trim();
    if (!template && (!text || text.length > 4096)) throw new PostRuleError("El mensaje tiene que tener entre 1 y 4096 caracteres");
    const payload: MessagePayload = { network: "whatsapp", to: normalizePhone(input.to), text, ...(template ? { template } : {}) };
    if (!(await this.deps.quotaStore.check("whatsapp_message"))) {
      await this.audit({ id: "-", type: "send_message" }, "blocked_quota", "draft_message blocked: daily quota reached");
      throw new QuotaExceededError("whatsapp_message");
    }
    const action = await this.deps.approvalsStore.create({ type: "send_message", payload });
    await this.audit(action, "pending");
    return action;
  }

  /**
   * Llamada a la herramienta de un conector que escribe: queda pendiente hasta
   * que un humano la apruebe. El resumen lo arma el código, no el modelo.
   */
  async queueConnectorCall(input: Omit<ConnectorCallPayload, "summary">): Promise<PendingAction> {
    const payload: ConnectorCallPayload = {
      connector: input.connector,
      connectorName: input.connectorName,
      tool: input.tool,
      args: input.args,
      summary: summarizeConnectorCall(input.connectorName, input.tool, input.args),
    };
    const action = await this.deps.approvalsStore.create({ type: "connector_call", payload });
    await this.audit(action, "pending", `${input.connector}/${input.tool}`);
    return action;
  }

  /**
   * Respuesta a un correo de la bandeja: queda pendiente hasta que un humano la
   * apruebe, con destinatarios, asunto y texto completos a la vista. Se ejecuta
   * como la llamada de un conector ("email"), así hereda aprobar y ejecutar una
   * sola vez y el resultado incierto.
   */
  async queueEmailReply(input: EmailReplyInput): Promise<PendingAction> {
    const to = input.to.map((a) => a.trim().toLowerCase());
    if (to.length === 0 || to.length > 20 || to.some((a) => !EMAIL_RE.test(a))) throw new ValidationError("Destinatarios de correo inválidos");
    const subject = input.subject.replace(/[\r\n]+/g, " ").trim().slice(0, 300);
    const text = input.text.slice(0, 20_000);
    const args: Record<string, unknown> = {
      to,
      subject,
      text,
      ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
      ...(input.references?.length ? { references: input.references.slice(0, 20) } : {}),
    };
    const payload: ConnectorCallPayload = {
      connector: EMAIL_CONNECTOR,
      connectorName: "Correo",
      tool: EMAIL_SEND_TOOL,
      args,
      summary: [`Correo · responder`, `Para: ${to.join(", ")}`, `Asunto: ${subject}`, "", text].join("\n"),
    };
    const action = await this.deps.approvalsStore.create({ type: "connector_call", payload });
    await this.audit(action, "pending", `${EMAIL_CONNECTOR}/${EMAIL_SEND_TOOL}`);
    return action;
  }

  /** Mensaje para el WhatsApp personal: queda en la bandeja y lo envía la persona. No gasta cupo. */
  async prepareWhatsAppLink(input: { to?: string | undefined; contactName?: string | undefined; text: string }): Promise<WhatsAppLinkDraft> {
    if (!this.deps.draftLog) throw new Error("No draft log configured");
    return (await this.deps.draftLog.record({
      kind: "whatsapp_link",
      ...(input.to ? { to: normalizePhone(input.to) } : {}),
      ...(input.contactName ? { contactName: input.contactName } : {}),
      draft: input.text,
    })) as WhatsAppLinkDraft;
  }

  private async consumeDraftQuota(type: "message_reply" | "profile_update"): Promise<void> {
    try {
      await this.deps.quotaStore.consume(type);
    } catch {
      await this.audit({ id: "-", type }, "blocked_quota", `${type} draft blocked: daily quota reached`);
      throw new QuotaExceededError(type);
    }
  }

  async draftMessageReply(input: {
    threadId: string;
    message: string;
    tone?: "neutral" | "warm" | "direct" | undefined;
    receivedMessage?: string | undefined;
    contactName?: string | undefined;
  }): Promise<{ draft: string; note: string }> {
    await this.consumeDraftQuota("message_reply");

    let draft: string;
    if (input.tone === "warm") {
      draft = `¡Hola!\n\n${input.message}\n\nSaludos,`;
    } else if (input.tone === "direct") {
      draft = input.message;
    } else {
      draft = `Hola,\n\n${input.message}`;
    }

    const record: Omit<MessageReplyDraft, "id" | "createdAt"> = {
      kind: "message_reply",
      threadId: input.threadId,
      input: input.message,
      draft,
      ...(input.tone ? { tone: input.tone } : {}),
      ...(input.receivedMessage ? { receivedMessage: input.receivedMessage } : {}),
      ...(input.contactName ? { contactName: input.contactName } : {}),
    };
    await this.deps.draftLog?.record(record);

    return { draft, note: "This is a draft. The human must apply it to LinkedIn manually." };
  }

  async draftProfileUpdate(input: {
    section: "headline" | "about" | "experience";
    proposedText: string;
    rationale?: string | undefined;
    currentText?: string | undefined;
  }): Promise<{ draft: string; note: string }> {
    await this.consumeDraftQuota("profile_update");

    let draft = input.proposedText;
    if (input.rationale) {
      draft += `\n\nRationale: ${input.rationale}`;
    }

    const record: Omit<ProfileUpdateDraft, "id" | "createdAt"> = {
      kind: "profile_update",
      section: input.section,
      proposedText: input.proposedText,
      draft,
      ...(input.rationale ? { rationale: input.rationale } : {}),
      ...(input.currentText ? { currentText: input.currentText } : {}),
    };
    await this.deps.draftLog?.record(record);

    return { draft, note: "This is a draft. The human must apply it to LinkedIn manually." };
  }

  async approve(id: string, options: DecisionOptions & { by: string }): Promise<PendingAction> {
    const action = await this.deps.approvalsStore.approve(id, options);
    await this.audit(
      action,
      "approved",
      `User ${options.by} approve${action.scheduledFor ? ` (scheduled for ${action.scheduledFor})` : action.executeRequestedAt ? " and execute" : ""}`,
      options.by,
    );
    return action;
  }

  async reject(id: string, options: DecisionOptions & { by: string }): Promise<PendingAction> {
    const action = await this.deps.approvalsStore.reject(id, options);
    await this.audit(action, "rejected", `User ${options.by} reject`, options.by, options.reason);
    return action;
  }

  /** El humano corrige el texto antes de decidir. La acción queda pendiente con un hash nuevo. */
  async editPost(id: string, payload: PostPayload, options: EditOptions & { by: string }): Promise<PendingAction> {
    const existing = await this.deps.approvalsStore.get(id);
    if (existing && existing.type !== "publish_post") {
      throw new ActionStateError(`Cannot edit action of type "${existing.type}": only publish_post can be edited`);
    }
    // La red y el video no se cambian al editar: se corrige el texto o la imagen.
    const current = (existing?.payload ?? {}) as Partial<StoredPostPayload>;
    const merged: PostPayload = {
      ...payload,
      ...(current.network ? { network: current.network } : {}),
      ...(current.videoMediaId ? { videoMediaId: current.videoMediaId } : {}),
    };
    const action = await this.deps.approvalsStore.edit(id, storedPostPayload(merged), options);
    await this.audit(action, "edited", `User ${options.by} edit`, options.by);
    return action;
  }

  /**
   * Publica las acciones aprobadas cuya hora programada ya llegó. Si no hay
   * LinkedIn conectado no hace nada: quedan aprobadas y se ven como pendientes de
   * conexión. Devuelve cuántas publicó y los errores, que quedan auditados.
   */
  async executeDue(now = new Date()): Promise<{ executed: string[]; failed: { id: string; error: string }[] }> {
    const due = (await this.deps.approvalsStore.list("approved")).filter(
      (a) => a.scheduledFor && new Date(a.scheduledFor).getTime() <= now.getTime() && new Date(a.expiresAt) > now,
    );
    const result = { executed: [] as string[], failed: [] as { id: string; error: string }[] };
    const connected = new Map<SocialNetwork, boolean>();
    for (const action of due) {
      if (action.type === "connector_call") {
        if (!this.deps.executeConnectorCall) continue;
        try {
          await this.execute(action.id, "programada");
          result.executed.push(action.id);
        } catch (error) {
          result.failed.push({ id: action.id, error: error instanceof Error ? error.message : String(error) });
        }
        continue;
      }
      const network = networkOf(action);
      if (!connected.has(network)) connected.set(network, Boolean(await this.publisherFor(network).catch(() => undefined)));
      if (!connected.get(network)) continue; // sin la red conectada queda aprobada, a la espera
      try {
        await this.execute(action.id, "programada");
        result.executed.push(action.id);
      } catch (error) {
        result.failed.push({ id: action.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return result;
  }

  /**
   * Pregunta a la red en qué quedaron los envíos que seguía procesando. Devuelve los
   * que se resolvieron: publicados, rechazados (quedan fallidos) o sin confirmar tras
   * `DELIVERY_TIMEOUT_MS`. El cupo no se devuelve: la red ya contó el envío.
   */
  async checkDeliveries(now = new Date()): Promise<{ settled: PendingAction[]; errors: { id: string; error: string }[] }> {
    const settled: PendingAction[] = [];
    const errors: { id: string; error: string }[] = [];
    for (const action of await this.deps.approvalsStore.list("executed")) {
      if (action.delivery?.state !== "processing") continue;
      const since = Date.parse(action.executedAt ?? action.createdAt);
      const age = now.getTime() - since;
      const last = action.delivery.checkedAt ? Date.parse(action.delivery.checkedAt) : since;
      if (now.getTime() - last < deliveryWaitMs(age)) continue;

      let check: DeliveryCheck = { state: "processing" };
      try {
        const publisher = await this.publisherFor(networkOf(action));
        const externalId = (action.result as { externalId?: string } | null | undefined)?.externalId;
        if (publisher && "publish" in publisher && publisher.checkDelivery && externalId) check = await publisher.checkDelivery(externalId);
      } catch (error) {
        // No saber todavía no es un rechazo: se vuelve a preguntar más tarde.
        errors.push({ id: action.id, error: error instanceof Error ? error.message : String(error) });
      }
      try {
        if (check.state === "rejected") {
          const failed = await this.deps.approvalsStore.recordDelivery(action.id, "rejected", check.reason);
          await this.audit(failed, "error", check.reason);
          settled.push(failed);
        } else if (check.state === "processing" && age < DELIVERY_TIMEOUT_MS) {
          await this.deps.approvalsStore.recordDelivery(action.id, "processing");
        } else {
          settled.push(await this.deps.approvalsStore.recordDelivery(action.id, check.state === "published" ? "published" : "unknown"));
        }
      } catch (error) {
        errors.push({ id: action.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { settled, errors };
  }

  /**
   * Cierra como fallidas las publicaciones que quedaron a medias por una caída y
   * lo deja en la auditoría. No reintenta: el humano revisa la red y decide.
   */
  async recoverInterrupted(olderThanMs = EXECUTING_TIMEOUT_MS, now = new Date()): Promise<PendingAction[]> {
    const recovered = await this.deps.approvalsStore.recoverInterrupted(olderThanMs, now);
    for (const action of recovered) {
      await this.audit(action, "error", action.error ?? "interrupted");
    }
    return recovered;
  }

  /**
   * Al arrancar: cierra como inciertas las que este mismo proceso dejó a medias al
   * caerse, sin esperar el plazo. Hay que llamarla antes de ejecutar nada.
   */
  async recoverOwn(now = new Date()): Promise<PendingAction[]> {
    if (!this.deps.owner) return [];
    const recovered = await this.deps.approvalsStore.recoverInterrupted(0, now, this.deps.owner);
    for (const action of recovered) await this.audit(action, "error", action.error ?? "interrupted");
    return recovered;
  }

  /** Acciones que la persona aprobó para ejecutar ya y todavía no empezaron. */
  async listExecuteRequests(): Promise<PendingAction[]> {
    return (await this.deps.approvalsStore.list("approved")).filter((a) => a.executeRequestedAt && runsOnApproval(a));
  }

  /**
   * Ejecuta una acción que la persona aprobó para ejecutar ya y devuelve cómo quedó.
   * No lanza si falla: el estado y el motivo quedan en la acción. Si no llegó a
   * empezar (red sin conectar, vencida), retira el pedido para que no salga más tarde.
   */
  async executeRequested(id: string, now = new Date()): Promise<PendingAction> {
    const action = await this.deps.approvalsStore.get(id);
    if (!action) throw new ActionNotFoundError(id);
    if (action.status !== "approved" || !action.executeRequestedAt || !runsOnApproval(action)) return action;
    try {
      if (now.getTime() - Date.parse(action.executeRequestedAt) > EXECUTE_REQUEST_MAX_AGE_MS) {
        throw new ActionStateError("Execution request is too old");
      }
      return await this.execute(id, action.requestedFrom?.channel ?? "approval");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const dropped = await this.deps.approvalsStore.dropExecutionRequest(id, message).catch(() => undefined);
      if (dropped) {
        await this.audit(dropped, "error", `Not executed, still approved: ${message}`);
        return dropped;
      }
      // Empezó (acá o en otro proceso): lo que vale es el estado guardado.
      return (await this.deps.approvalsStore.get(id)) ?? action;
    }
  }

  private async publisherFor(network: SocialNetwork): Promise<PostPublisher | NetworkPublisher | undefined> {
    if (network === "linkedin") return this.getPublisher();
    return this.deps.resolveNetworkPublisher?.(network);
  }

  /**
   * Ejecuta una acción aprobada. Orden: reservar (verifica estado, TTL y hash) →
   * consumir el cupo de su red → llamar a la API oficial → marcar executed y
   * auditar. Si la red falla, la acción queda "failed", se devuelve el cupo y se
   * audita el error.
   */
  async execute(id: string, source: string): Promise<PendingAction> {
    const existing = await this.deps.approvalsStore.get(id);
    if (!existing) {
      throw new ActionNotFoundError(id);
    }
    if (existing.status === "pending") {
      throw new ActionStateError(`Cannot execute action: action is in "pending" status. A human must approve it first.`);
    }
    if (existing.type === "connector_call") return this.executeConnector(existing, source);
    if (existing.type !== "publish_post" && existing.type !== "send_message") {
      throw new ActionStateError(`Cannot execute action of type "${existing.type}": it is a draft the human applies manually`);
    }
    const network = networkOf(existing);
    const publisher = await this.publisherFor(network);
    if (!publisher) {
      throw new PublishError(
        network === "linkedin"
          ? "No adapter configured for execution. Connect LinkedIn in the dashboard settings or set LINKEDIN_ACCESS_TOKEN."
          : `No adapter configured for ${network}. Add its credentials in the dashboard settings.`,
      );
    }
    const quota: QuotaAction = existing.type === "send_message" ? "whatsapp_message" : postQuotaFor(network as PostNetwork);

    const action = await this.deps.approvalsStore.claimForExecution(id, runsOnApproval(existing) ? this.deps.owner : undefined);
    await this.audit(action, "executing", `Execution started via ${source}`);

    try {
      await this.deps.quotaStore.consume(quota);
    } catch {
      await this.deps.approvalsStore.failExecution(id, "Daily quota reached");
      await this.audit(action, "blocked_quota", `execute blocked: daily quota reached (${quota})`);
      throw new QuotaExceededError(quota);
    }

    let result: { postUrn: string } | { externalId: string; url?: string };
    try {
      result = await this.withSafeRetries<{ postUrn: string } | { externalId: string; url?: string }>(action, () =>
        "publishPost" in publisher
          ? publisher.publishPost(action.payload as PostPayload)
          : publisher.publish(action.payload as StoredPostPayload | MessagePayload),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const uncertain = error instanceof UncertainResultError;
      // Si puede haber salido, el cupo se da por usado.
      if (!uncertain) await this.deps.quotaStore.release(quota);
      await this.deps.approvalsStore.failExecution(id, message, { uncertain });
      await this.audit(action, "error", message);
      throw error instanceof PublishError ? error : new PublishError(message, { cause: error });
    }

    const executed = await this.deps.approvalsStore.completeExecution(id, result, { processing: "publish" in publisher && Boolean(publisher.checkDelivery) });
    const ref = "postUrn" in result ? result.postUrn : `${network}:${result.externalId}`;
    await this.audit(executed, "executed", `Published ${ref} via ${source}`);
    return executed;
  }

  /**
   * Reintenta solo lo que seguro no salió y falló por algo pasajero. Cualquier otra
   * falla, incluida una incierta, se devuelve al primer intento: reintentarla podría
   * duplicar el envío. Cada reintento queda en la auditoría.
   */
  private async withSafeRetries<T>(action: Pick<PendingAction, "id" | "type">, run: () => Promise<T>): Promise<T> {
    const delays = this.deps.retryDelaysMs ?? SAFE_RETRY_DELAYS_MS;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof NotSentError) || !error.retryable || attempt >= delays.length) throw error;
        await this.audit(action, "retry", `Reintento ${attempt + 1} de ${delays.length}: ${error.message}`);
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
    }
  }

  /** Igual que una publicación, sin cupo: reservar → llamar al conector → cerrar y auditar. */
  private async executeConnector(existing: PendingAction, source: string): Promise<PendingAction> {
    const run = this.deps.executeConnectorCall;
    if (!run) throw new PublishError("Los conectores no están disponibles en este proceso.");
    const action = await this.deps.approvalsStore.claimForExecution(existing.id, this.deps.owner);
    const payload = action.payload as ConnectorCallPayload;
    await this.audit(action, "executing", `Execution started via ${source}`);
    let text: string;
    try {
      ({ text } = await this.withSafeRetries(action, () => run(payload)));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.deps.approvalsStore.failExecution(existing.id, message, { uncertain: error instanceof UncertainResultError });
      await this.audit(action, "error", message);
      throw error instanceof PublishError ? error : new PublishError(message, { cause: error });
    }
    const resultText = text.length > CONNECTOR_RESULT_MAX_CHARS ? `${text.slice(0, CONNECTOR_RESULT_MAX_CHARS)}…` : text;
    const executed = await this.deps.approvalsStore.completeExecution(existing.id, { externalId: `${payload.connector}/${payload.tool}`, text: resultText });
    await this.audit(executed, "executed", `Ran ${payload.connector}/${payload.tool} via ${source}`);
    return executed;
  }
}

export * from "./outcome.js";
