import crypto from "node:crypto";
import path from "node:path";

import type { Assistant, ConversationRepository, TurnEvent } from "@social-pilot/assistant";
import {
  networkOf,
  parseList,
  readJsonFile,
  runsOnApproval,
  unreportedOutcomes,
  withFileLock,
  writeJsonFile,
  type ActionService,
  type ApprovalsStore,
  type PendingAction,
} from "@social-pilot/core";

import type { ApprovalExecutor } from "./executor.js";
import { formatPairingCode, PairingLimitError, PAIRING_CODE_TTL_MS, type TelegramAccessStore } from "./telegram-access.js";
import { VOICE_NOTE_MAX_BYTES, VOICE_NOTE_MAX_SECONDS, type TelegramVoiceDeps } from "./telegram-voice.js";

/**
 * Bot de Telegram: aprobaciones y conversación.
 *
 * Aprobaciones: avisa cada acción pendiente nueva con dos botones, Aprobar y
 * Rechazar, a los chats de TELEGRAM_ALLOWED_CHAT_IDS. Una pulsación solo cuenta
 * si viene de un usuario de TELEGRAM_ALLOWED_USER_IDS, en uno de esos chats, y
 * si la acción sigue pendiente con el mismo hash que se mostró: si alguien la
 * editó después, el botón ya no vale. La decisión pasa por el mismo
 * `ActionService` que el dashboard y queda auditada como "<nombre> (Telegram)".
 * El botón "Aprobar y publicar" (o "y ejecutar") le pide al ejecutor de la API que
 * la acción salga ya, y el resultado llega al mismo chat. Un mensaje de WhatsApp
 * solo se aprueba: se envía desde el panel o a su hora.
 *
 * Conversación: en un chat privado, un usuario permitido o emparejado habla con
 * el mismo asistente del panel (canal `telegram`, misma memoria, mismas
 * herramientas y misma política). Lo que pide confirmación llega con botones Sí
 * y No, que solo valen para esa confirmación. Quien escribe por primera vez
 * recibe un código de emparejamiento y no entra hasta que se apruebe en el panel.
 */

export const TELEGRAM_BASE_URL = "https://api.telegram.org";

/** Prefijo del hash que viaja en el botón (callback_data admite 64 bytes). */
const HASH_PREFIX = 16;

const NETWORK_LABEL: Record<string, string> = {
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  telegram: "Telegram",
  bluesky: "Bluesky",
  whatsapp: "WhatsApp",
};

const STATUS_LABEL: Record<string, string> = {
  approved: "Aprobada",
  rejected: "Rechazada",
  executed: "Publicada",
  executing: "Publicándose",
  failed: "Falló al publicar",
  expired: "Vencida",
};

export type TelegramConfig = {
  token: string;
  allowedChatIds: string[];
  allowedUserIds: string[];
};

/**
 * Lee la configuración del entorno; undefined sin token. Con el token solo, el
 * bot conversa con las cuentas emparejadas y no avisa pendientes. Para aprobar
 * por Telegram hacen falta las dos listas: una sola es un error, para que nadie
 * quede aprobando sin querer desde un chat o con un usuario que no se eligió.
 */
export function telegramConfigFromEnv(env: NodeJS.ProcessEnv): TelegramConfig | { error: string } | undefined {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return undefined;
  const allowedChatIds = parseList(env.TELEGRAM_ALLOWED_CHAT_IDS);
  const allowedUserIds = parseList(env.TELEGRAM_ALLOWED_USER_IDS);
  if (!allowedChatIds.length !== !allowedUserIds.length) {
    return { error: "TELEGRAM_ALLOWED_CHAT_IDS y TELEGRAM_ALLOWED_USER_IDS van juntas: definí las dos o ninguna" };
  }
  if ([...allowedChatIds, ...allowedUserIds].some((id) => !/^-?\d{1,20}$/.test(id))) {
    return { error: "TELEGRAM_ALLOWED_CHAT_IDS y TELEGRAM_ALLOWED_USER_IDS tienen que ser ids numéricos" };
  }
  return { token, allowedChatIds, allowedUserIds };
}

/** Largo máximo de un mensaje de Telegram es 4096; se corta antes por las dudas. */
const MESSAGE_CHUNK = 4000;
/** Lo que la persona puede mandar de una vez, igual que en el chat del panel. */
const MAX_INPUT_CHARS = 8000;
/** Mensajes en espera por chat mientras el asistente responde el anterior. */
const MAX_QUEUED_PER_CHAT = 3;

type Sent = { chatId: string; messageId: number };
type TelegramState = { offset: number; notified: Record<string, Sent[]>; chats?: Record<string, string> };

type TelegramUser = { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };

type TelegramUpdate = {
  update_id: number;
  callback_query?: {
    id: string;
    from: TelegramUser;
    data?: string;
    message?: { message_id: number; chat: { id: number } };
  };
  message?: {
    message_id: number;
    from?: TelegramUser;
    chat: { id: number; type?: string };
    text?: string;
    voice?: { file_id: string; duration?: number; mime_type?: string; file_size?: number };
  };
};

type TelegramMessage = NonNullable<TelegramUpdate["message"]>;
type TelegramCallback = NonNullable<TelegramUpdate["callback_query"]>;

/** Lo que necesita el bot para conversar. Sin esto solo hace aprobaciones. */
export type TelegramChatDeps = {
  assistant: Pick<Assistant, "respond">;
  conversations: Pick<ConversationRepository, "get">;
  access: TelegramAccessStore;
  /** Si hay un LLM configurado (Ajustes > Asistente). */
  ready?: (() => Promise<boolean>) | undefined;
  /** Notas de voz: sin esto el bot contesta que solo lee texto. */
  voice?: TelegramVoiceDeps | undefined;
};

export type TelegramDeps = {
  config: TelegramConfig;
  approvalsStore: ApprovalsStore;
  service: Pick<ActionService, "approve" | "reject">;
  executor: Pick<ApprovalExecutor, "settle">;
  storageDir: string;
  chat?: TelegramChatDeps | undefined;
  timeZone?: string | undefined;
  fetchFn?: typeof fetch | undefined;
  baseUrl?: string | undefined;
  now?: (() => Date) | undefined;
  log?: ((message: string) => void) | undefined;
};

const HELP = `Soy tu asistente. Escribime como en el chat del panel: puedo anotar tareas, recordatorios y notas, revisar tu agenda, buscar en lo que me contaste y preparar borradores. Nada se publica sin tu aprobación.

/nueva empieza una conversación nueva.
/ayuda muestra este mensaje.`;

/** Corta un texto largo en mensajes de Telegram, por párrafos o líneas cuando se puede. */
export function splitForTelegram(text: string, size = MESSAGE_CHUNK): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > size) {
    const window = rest.slice(0, size);
    const cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"));
    const at = cut > size / 2 ? cut : size;
    chunks.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function displayName(user: TelegramUser): string {
  return [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || user.username || String(user.id);
}

export class TelegramApiError extends Error {
  override name = "TelegramApiError";
}

/** Texto plano (sin parse_mode): lo que escribió el asistente no puede dar formato ni enlaces. */
export function describeForTelegram(action: PendingAction, timeZone?: string): string {
  const expires = new Date(action.expiresAt).toLocaleString("es-CL", {
    ...(timeZone ? { timeZone } : {}),
    dateStyle: "short",
    timeStyle: "short",
  });
  if (action.type === "connector_call") {
    // El resumen lo arma el código con la herramienta y sus argumentos.
    const summary = (action.payload as { summary?: string }).summary ?? "";
    return `Acción de un conector
${summary.slice(0, 1500)}${summary.length > 1500 ? "…" : ""}

Vence: ${expires}`;
  }
  const network = NETWORK_LABEL[networkOf(action)] ?? networkOf(action);
  const payload = action.payload as { text?: string; to?: string; imageMediaId?: string; videoMediaId?: string };
  const what =
    action.type === "send_message" ? `Mensaje de ${network} a +${payload.to ?? "?"}` : `Publicación en ${network}`;
  const media = payload.videoMediaId ? "\n(con video)" : payload.imageMediaId ? "\n(con imagen)" : "";
  const text = (payload.text ?? "").slice(0, 1500);
  return `${what}${media}\n\n${text}${(payload.text ?? "").length > 1500 ? "…" : ""}\n\nVence: ${expires}`;
}

/** El botón dice qué pasa al apretarlo. */
function approveLabel(action: PendingAction): string {
  if (!runsOnApproval(action)) return "Aprobar";
  return action.type === "connector_call" ? "Aprobar y ejecutar" : "Aprobar y publicar";
}

export function createTelegramBot(deps: TelegramDeps) {
  const fetchFn = deps.fetchFn ?? fetch;
  const log = deps.log ?? ((message: string) => console.error(`[social-pilot telegram] ${message}`));
  const controller = new AbortController();
  /** Una cola por chat: los turnos de una misma persona van de a uno. */
  const queues = new Map<string, { tail: Promise<void>; size: number }>();
  const base = `${(deps.baseUrl ?? TELEGRAM_BASE_URL).replace(/\/+$/, "")}/bot${deps.config.token}`;
  const statePath = path.join(deps.storageDir, "telegram-state.json");
  const now = deps.now ?? (() => new Date());
  const allowedChats = new Set(deps.config.allowedChatIds);
  const allowedUsers = new Set(deps.config.allowedUserIds);

  async function call<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    let response: Response;
    try {
      response = await fetchFn(`${base}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      // El token va en la URL: el mensaje de error nunca la incluye.
      throw new TelegramApiError(`Telegram ${method}: no se pudo conectar`);
    }
    const data = (await response.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!response.ok || !data.ok) {
      throw new TelegramApiError(`Telegram ${method} (${response.status}): ${data.description ?? "error"}`);
    }
    return data.result as T;
  }

  async function updateState(fn: (state: TelegramState) => Promise<void> | void): Promise<TelegramState> {
    return withFileLock(statePath, async () => {
      const state = await readJsonFile<TelegramState>(statePath, { offset: 0, notified: {} });
      await fn(state);
      await writeJsonFile(statePath, state);
      return state;
    });
  }

  // El verbo viaja en el botón: `x` aprueba y ejecuta, `a` solo aprueba. Así un aviso
  // viejo, que decía "Aprobar" a secas, sigue haciendo solo eso.
  const buttons = (action: PendingAction) => ({
    inline_keyboard: [
      [
        { text: approveLabel(action), callback_data: `${runsOnApproval(action) ? "x" : "a"}:${action.id}:${action.payloadHash.slice(0, HASH_PREFIX)}` },
        { text: "Rechazar", callback_data: `r:${action.id}:${action.payloadHash.slice(0, HASH_PREFIX)}` },
      ],
    ],
  });

  async function closeMessages(sent: Sent[], text: string): Promise<void> {
    for (const message of sent) {
      await call("editMessageText", { chat_id: message.chatId, message_id: message.messageId, text }).catch(() => undefined);
    }
  }

  /**
   * Avisa las pendientes nuevas y cierra los avisos de las que ya se decidieron
   * (en el panel, por voz o por Telegram). Devuelve cuántos avisos mandó.
   */
  async function notifyPending(): Promise<number> {
    if (!allowedChats.size) return 0;
    const at = now();
    const actions = await deps.approvalsStore.list();
    const byId = new Map(actions.map((a) => [a.id, a]));
    let sentCount = 0;
    await updateState(async (state) => {
      for (const [id, sent] of Object.entries(state.notified)) {
        const action = byId.get(id);
        const expired = action && action.status === "pending" && new Date(action.expiresAt) <= at;
        if (!action || action.status !== "pending" || expired) {
          const label = !action ? "Ya no está en la cola" : expired ? STATUS_LABEL.expired : (STATUS_LABEL[action.status] ?? action.status);
          await closeMessages(sent, `${action ? describeForTelegram(action, deps.timeZone) : ""}\n\n${label}.`.trim());
          delete state.notified[id];
        }
      }
      const fresh = actions
        .filter((a) => a.status === "pending" && new Date(a.expiresAt) > at && !state.notified[a.id])
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const action of fresh) {
        const sent: Sent[] = [];
        for (const chatId of allowedChats) {
          const message = await call<{ message_id: number }>("sendMessage", {
            chat_id: chatId,
            text: `Nueva acción para aprobar\n\n${describeForTelegram(action, deps.timeZone)}`,
            reply_markup: buttons(action),
          });
          sent.push({ chatId, messageId: message.message_id });
          sentCount += 1;
        }
        state.notified[action.id] = sent;
      }
    });
    return sentCount;
  }

  /** Resultados ya mandados o en camino, para no repetirlos si dos vueltas se cruzan. */
  const reporting = new Set<string>();
  /** Ejecuciones pedidas desde el bot, en curso. */
  const executions = new Set<Promise<void>>();

  /**
   * Cuenta cómo terminó lo que se aprobó desde Telegram, en el chat donde se aprobó.
   * Se anota después de mandarlo: si el bot se reinicia en el medio, lo cuenta al volver.
   */
  async function reportOutcomes(): Promise<number> {
    let count = 0;
    for (const { action, outcome } of unreportedOutcomes(await deps.approvalsStore.list(), "telegram", now())) {
      const chatId = action.requestedFrom?.ref;
      // Con el estado: TikTok puede rechazar después un video que ya se contó como subido.
      const key = `${action.id}:${action.status}`;
      if (!chatId || !allowedChats.has(chatId) || reporting.has(key)) continue;
      reporting.add(key);
      try {
        const url = (action.result as { url?: unknown } | null | undefined)?.url;
        const link = outcome.status === "executed" && typeof url === "string" ? `\n${url}` : "";
        // Por caracteres completos: Telegram rechaza un emoji partido.
        const about = [...describeForTelegram(action, deps.timeZone).split("\n\nVence:")[0]!].slice(0, 200).join("");
        await send(chatId, `${outcome.text}${link}\n\n${about}`);
      } catch (error) {
        // Se vuelve a intentar en la próxima vuelta, sin frenar los demás resultados.
        reporting.delete(key);
        log(`resultado sin avisar: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      await deps.approvalsStore.markOutcomeReported(action.id);
      count += 1;
    }
    return count;
  }

  /** Pide la ejecución sin frenar los demás mensajes y cuenta el resultado al terminar. */
  function executeAndReport(id: string): void {
    const work: Promise<void> = deps.executor
      .settle(id)
      .then(() => reportOutcomes())
      .catch((error: unknown) => log(error instanceof Error ? error.message : String(error)))
      .then(() => void executions.delete(work));
    executions.add(work);
  }

  async function answer(queryId: string, text: string): Promise<void> {
    await call("answerCallbackQuery", { callback_query_id: queryId, text }).catch(() => undefined);
  }

  async function send(chatId: string, text: string, extra: Record<string, unknown> = {}): Promise<void> {
    const chunks = splitForTelegram(text);
    for (const [i, chunk] of chunks.entries()) {
      // Los botones van en el último pedazo, debajo de la pregunta.
      await call("sendMessage", { chat_id: chatId, text: chunk, ...(i === chunks.length - 1 ? extra : {}) });
    }
  }

  /* ---------- Conversación ---------- */

  /** En Telegram un chat privado tiene el mismo id que la persona. */
  const isPrivate = (chatId: string, userId: string, type?: string) => chatId === userId && (type === undefined || type === "private");

  async function canChat(userId: string): Promise<boolean> {
    if (!deps.chat) return false;
    return allowedUsers.has(userId) || (await deps.chat.access.isPaired(userId));
  }

  async function conversationOf(chatId: string): Promise<string | undefined> {
    return (await readJsonFile<TelegramState>(statePath, { offset: 0, notified: {} })).chats?.[chatId];
  }

  /** Encola un turno del asistente para este chat; devuelve false si la cola está llena. */
  function enqueue(chatId: string, work: () => Promise<void>): boolean {
    const queue = queues.get(chatId) ?? { tail: Promise.resolve(), size: 0 };
    if (queue.size >= MAX_QUEUED_PER_CHAT) return false;
    queue.size += 1;
    queue.tail = queue.tail
      .then(work)
      .catch((error: unknown) => log(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        queue.size -= 1;
        if (queue.size === 0 && queues.get(chatId) === queue) queues.delete(chatId);
      });
    queues.set(chatId, queue);
    return true;
  }

  /** Un turno del asistente y su respuesta, con "escribiendo…" mientras tanto. */
  async function converse(chatId: string, input: { text: string } | { confirmation: "approve" | "reject" }): Promise<void> {
    const chat = deps.chat!;
    if (chat.ready && !(await chat.ready())) {
      await send(chatId, "Todavía no tengo un modelo de lenguaje configurado. Elegilo en el panel, en Ajustes > Asistente, y escribime de nuevo.");
      return;
    }
    let conversationId = await conversationOf(chatId);
    if (!conversationId) {
      const id = crypto.randomUUID();
      await updateState((state) => {
        state.chats = { ...state.chats, [chatId]: id };
      });
      conversationId = id;
    }
    const typing = () => call("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => undefined);
    void typing();
    const timer = setInterval(() => void typing(), 4_500);
    timer.unref();
    let confirmation: Extract<TurnEvent, { type: "confirmation_required" }> | undefined;
    try {
      const result = await chat.assistant.respond({
        channel: "telegram",
        conversationId,
        createIfMissing: true,
        stream: false,
        signal: controller.signal,
        ...("text" in input ? { text: input.text } : { text: "", confirmation: input.confirmation }),
        onEvent: (event) => {
          if (event.type === "confirmation_required") confirmation = event;
        },
      });
      const prefix = confirmation?.id.slice(0, 40);
      const markup =
        confirmation && /^[\w-]{1,40}$/.test(prefix ?? "")
          ? {
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: "Sí", callback_data: `c:y:${prefix}` },
                    { text: "No", callback_data: `c:n:${prefix}` },
                  ],
                ],
              },
            }
          : {};
      await send(chatId, result.text || "Listo.", markup);
    } catch (error) {
      if (controller.signal.aborted) return;
      // El detalle (que puede traer datos del proveedor) va al registro, no al chat.
      log(`turno de Telegram: ${error instanceof Error ? error.message : String(error)}`);
      await send(chatId, "No pude responder esta vez. Probá de nuevo en un rato.").catch(() => undefined);
    } finally {
      clearInterval(timer);
    }
  }

  /** Procesa un mensaje. Devuelve el resultado, para los tests y el registro. */
  async function handleMessage(message: TelegramMessage): Promise<string> {
    const from = message.from;
    if (!deps.chat || !from || from.is_bot) return "ignored";
    const userId = String(from.id);
    const chatId = String(message.chat.id);
    // En grupos el bot no conversa: lo que se dice ahí lo leen otras personas.
    if (!isPrivate(chatId, userId, message.chat.type)) return "ignored_group";

    if (!(await canChat(userId))) {
      try {
        const { request, fresh } = await deps.chat.access.request({
          userId,
          chatId,
          name: displayName(from),
          ...(from.username ? { username: from.username } : {}),
        });
        // A quien insiste no se le repite el código: se le contesta una sola vez.
        if (fresh) {
          await send(
            chatId,
            `Hola. Para hablar conmigo, quien me administra tiene que aprobarte. Tu código es ${formatPairingCode(request.code)}: pasáselo para que lo apruebe en el panel, en Ajustes > Telegram. Vence en ${PAIRING_CODE_TTL_MS / 60_000} minutos.`,
          );
        }
        return fresh ? "pairing" : "pairing_pending";
      } catch (error) {
        if (error instanceof PairingLimitError) return "pairing_full";
        throw error;
      }
    }

    if (message.voice && !message.text) return handleVoice(chatId, message.voice);
    const text = message.text?.trim();
    if (!text) {
      await send(chatId, "Por ahora solo leo mensajes de texto.");
      return "unsupported";
    }
    const command = /^\/(\w+)(?:@\w+)?(?:\s|$)/.exec(text)?.[1]?.toLowerCase();
    if (command === "nueva") {
      await updateState((state) => {
        if (state.chats) delete state.chats[chatId];
      });
      await send(chatId, "Listo, empezamos una conversación nueva.");
      return "new_conversation";
    }
    if (command) {
      await send(chatId, HELP);
      return "help";
    }
    if (text.length > MAX_INPUT_CHARS) {
      await send(chatId, `El mensaje es muy largo: mandame hasta ${MAX_INPUT_CHARS} caracteres.`);
      return "too_long";
    }
    if (!enqueue(chatId, () => converse(chatId, { text }))) {
      await send(chatId, "Dame un momento: todavía estoy respondiendo lo anterior.");
      return "busy";
    }
    return "queued";
  }

  /**
   * Nota de voz de una persona emparejada: se descarga, se pasa a texto y se
   * contesta como si la hubiera escrito. Antes de responder se le muestra lo que
   * se entendió, para que pueda corregirlo.
   */
  async function handleVoice(chatId: string, voice: NonNullable<TelegramMessage["voice"]>): Promise<string> {
    const stt = deps.chat?.voice;
    if (!stt) {
      await send(chatId, "Por ahora solo leo mensajes de texto.");
      return "unsupported";
    }
    if ((voice.duration ?? 0) > VOICE_NOTE_MAX_SECONDS || (voice.file_size ?? 0) > VOICE_NOTE_MAX_BYTES) {
      await send(chatId, `La nota es muy larga: mandame hasta ${VOICE_NOTE_MAX_SECONDS / 60} minutos.`);
      return "too_long";
    }
    const work = async () => {
      const text = (await transcribeVoice(voice.file_id, stt)).trim().slice(0, MAX_INPUT_CHARS);
      if (!text) {
        await send(chatId, "No entendí la nota de voz. ¿Me la repetís o me lo escribís?");
        return;
      }
      await send(chatId, `Escuché: «${text}»`);
      await converse(chatId, { text });
    };
    if (!enqueue(chatId, work)) {
      await send(chatId, "Dame un momento: todavía estoy respondiendo lo anterior.");
      return "busy";
    }
    return "queued_voice";
  }

  async function transcribeVoice(fileId: string, stt: TelegramVoiceDeps): Promise<string> {
    const file = await call<{ file_path?: string; file_size?: number }>("getFile", { file_id: fileId }, controller.signal);
    if (!file.file_path || !/^[\w./-]{1,200}$/.test(file.file_path) || file.file_path.includes("..")) {
      throw new TelegramApiError("Telegram getFile: ruta de archivo inválida");
    }
    if ((file.file_size ?? 0) > VOICE_NOTE_MAX_BYTES) throw new TelegramApiError("Telegram getFile: la nota es muy grande");
    const fileBase = `${(deps.baseUrl ?? TELEGRAM_BASE_URL).replace(/\/+$/, "")}/file/bot${deps.config.token}`;
    let response: Response;
    try {
      response = await fetchFn(`${fileBase}/${file.file_path}`, { signal: controller.signal });
    } catch {
      throw new TelegramApiError("Telegram: no se pudo descargar la nota de voz");
    }
    if (!response.ok) throw new TelegramApiError(`Telegram: no se pudo descargar la nota de voz (${response.status})`);
    const audio = Buffer.from(await response.arrayBuffer());
    if (audio.length > VOICE_NOTE_MAX_BYTES) throw new TelegramApiError("Telegram: la nota es muy grande");
    return stt.transcribeNote(audio, controller.signal);
  }

  /** Botones Sí y No de una confirmación del asistente. */
  async function handleConfirmation(query: TelegramCallback, decision: "approve" | "reject", prefix: string): Promise<string> {
    const userId = String(query.from.id);
    const chatId = query.message ? String(query.message.chat.id) : "";
    if (!isPrivate(chatId, userId) || !(await canChat(userId))) {
      await answer(query.id, "No tenés permiso para responder esto.");
      return "unauthorized";
    }
    const conversationId = await conversationOf(chatId);
    const record = conversationId ? await deps.chat!.conversations.get(conversationId) : null;
    if (!record?.pendingConfirmation?.call.id.startsWith(prefix)) {
      await answer(query.id, "Esta confirmación ya no está pendiente.");
      return "stale";
    }
    await answer(query.id, decision === "approve" ? "Confirmado" : "Cancelado");
    if (query.message) {
      await call("editMessageReplyMarkup", { chat_id: chatId, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(
        () => undefined,
      );
    }
    if (!enqueue(chatId, () => converse(chatId, { confirmation: decision }))) {
      await answer(query.id, "Todavía estoy respondiendo lo anterior.");
      return "busy";
    }
    return decision === "approve" ? "confirmed" : "cancelled";
  }

  /* ---------- Aprobaciones ---------- */

  /** Procesa una pulsación. Devuelve el resultado, para los tests y el registro. */
  async function handleCallback(query: TelegramCallback): Promise<string> {
    const confirm = /^c:([yn]):([\w-]{1,40})$/.exec(query.data ?? "");
    if (confirm && deps.chat) return handleConfirmation(query, confirm[1] === "y" ? "approve" : "reject", confirm[2]!);

    const chatId = query.message ? String(query.message.chat.id) : "";
    if (!allowedUsers.has(String(query.from.id)) || !allowedChats.has(chatId)) {
      await answer(query.id, "No tenés permiso para decidir esta acción.");
      return "unauthorized";
    }
    const match = /^([axr]):([\w-]{1,64}):([0-9a-f]{16})$/.exec(query.data ?? "");
    if (!match) {
      await answer(query.id, "Botón no reconocido.");
      return "invalid";
    }
    const [, verb, id, prefix] = match as unknown as [string, "a" | "x" | "r", string, string];
    const action = await deps.approvalsStore.get(id);
    if (!action || action.status !== "pending" || new Date(action.expiresAt) <= now()) {
      await answer(query.id, "Esta acción ya no está pendiente.");
      return "stale";
    }
    if (!action.payloadHash.startsWith(prefix)) {
      await answer(query.id, "La acción cambió desde este aviso. Revisala en el panel.");
      return "changed";
    }
    const name = query.from.first_name?.trim() || query.from.username || String(query.from.id);
    const options = { by: `${name.slice(0, 60)} (Telegram)`, expectedHash: action.payloadHash };
    const decided =
      verb === "r"
        ? await deps.service.reject(id, options)
        : await deps.service.approve(id, { ...options, ...(verb === "x" ? { execute: { channel: "telegram" as const, ref: chatId } } : {}) });
    const running = Boolean(decided.executeRequestedAt);
    if (running) executeAndReport(id);
    await answer(query.id, verb === "r" ? "Rechazada" : running ? "Aprobada, en marcha" : "Aprobada");
    // Se cierra aquí mismo; notifyPending ya no tiene que tocarla.
    let sent: Sent[] = [];
    await updateState((state) => {
      sent = state.notified[id] ?? [];
      delete state.notified[id];
    }).catch(() => undefined);
    const label =
      verb === "r"
        ? `Rechazada por ${name}.`
        : running
          ? `Aprobada por ${name}. Está en marcha: te aviso acá cómo termina.`
          : `Aprobada por ${name}. Se publica desde el panel o a la hora programada.`;
    const targets = sent.length ? sent : query.message ? [{ chatId, messageId: query.message.message_id }] : [];
    await closeMessages(targets, `${describeForTelegram(decided, deps.timeZone)}\n\n${label}`);
    return verb === "r" ? "rejected" : "approved";
  }

  /**
   * Una vuelta de getUpdates (long poll de hasta `timeoutSeconds`). Las
   * respuestas del asistente quedan en cola por chat; `idle()` espera a que
   * terminen.
   */
  async function pollOnce(timeoutSeconds = 0, signal?: AbortSignal): Promise<string[]> {
    const { offset } = await readJsonFile<TelegramState>(statePath, { offset: 0, notified: {} });
    const updates = await call<TelegramUpdate[]>(
      "getUpdates",
      { offset, timeout: timeoutSeconds, allowed_updates: deps.chat ? ["callback_query", "message"] : ["callback_query"] },
      signal,
    );
    const results: string[] = [];
    for (const update of updates) {
      if (update.callback_query) {
        results.push(
          await handleCallback(update.callback_query).catch((error: unknown) => {
            void answer(update.callback_query?.id ?? "", "No se pudo registrar la decisión.");
            return `error: ${error instanceof Error ? error.message : String(error)}`;
          }),
        );
      } else if (update.message) {
        results.push(await handleMessage(update.message).catch((error: unknown) => `error: ${error instanceof Error ? error.message : String(error)}`));
      }
      await updateState((s) => {
        s.offset = Math.max(s.offset, update.update_id + 1);
      });
    }
    return results;
  }

  /** Espera a que terminen las respuestas y las ejecuciones en curso. */
  async function idle(): Promise<void> {
    while (queues.size || executions.size) await Promise.all([...[...queues.values()].map((q) => q.tail), ...executions]);
  }

  /** Arranca el bot: long poll de mensajes y pulsaciones y revisión de pendientes cada `notifyMs`. */
  function start(options: { notifyMs?: number } = {}): () => void {
    const timer = setInterval(() => {
      for (const task of [notifyPending, reportOutcomes]) {
        task().catch((error: unknown) => log(error instanceof Error ? error.message : String(error)));
      }
    }, options.notifyMs ?? 10_000);
    timer.unref();
    void (async () => {
      while (!controller.signal.aborted) {
        try {
          for (const result of await pollOnce(25, controller.signal)) {
            if (result.startsWith("error") || result === "unauthorized" || result === "invalid") log(`actualización ignorada: ${result}`);
          }
        } catch (error) {
          if (controller.signal.aborted) break;
          log(error instanceof Error ? error.message : String(error));
          await new Promise((resolve) => setTimeout(resolve, 5_000).unref());
        }
      }
    })();
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }

  return { notifyPending, reportOutcomes, pollOnce, handleCallback, handleMessage, idle, start };
}
