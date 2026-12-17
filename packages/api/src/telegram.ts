import path from "node:path";

import {
  networkOf,
  parseList,
  readJsonFile,
  withFileLock,
  writeJsonFile,
  type ActionService,
  type ApprovalsStore,
  type PendingAction,
} from "@social-pilot/core";

/**
 * Aprobaciones por Telegram.
 *
 * El bot avisa cada acción pendiente nueva con dos botones, Aprobar y Rechazar,
 * a los chats permitidos. Una pulsación solo cuenta si viene de un usuario
 * permitido, en un chat permitido, y si la acción sigue pendiente con el mismo
 * hash que se mostró: si alguien la editó después, el botón ya no vale. La
 * decisión pasa por el mismo `ActionService` que el dashboard y queda auditada
 * como "<nombre> (Telegram)". El bot no ejecuta: aprobar no publica.
 */

export const TELEGRAM_BASE_URL = "https://api.telegram.org";

/** Prefijo del hash que viaja en el botón (callback_data admite 64 bytes). */
const HASH_PREFIX = 16;

const NETWORK_LABEL: Record<string, string> = {
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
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
 * Lee la configuración del entorno. Devuelve undefined si falta algo: sin
 * lista de usuarios y chats permitidos el bot no arranca, para que nadie más
 * pueda aprobar.
 */
export function telegramConfigFromEnv(env: NodeJS.ProcessEnv): TelegramConfig | { error: string } | undefined {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return undefined;
  const allowedChatIds = parseList(env.TELEGRAM_ALLOWED_CHAT_IDS);
  const allowedUserIds = parseList(env.TELEGRAM_ALLOWED_USER_IDS);
  if (!allowedChatIds.length || !allowedUserIds.length) {
    return { error: "TELEGRAM_BOT_TOKEN está definido pero faltan TELEGRAM_ALLOWED_CHAT_IDS y TELEGRAM_ALLOWED_USER_IDS" };
  }
  if ([...allowedChatIds, ...allowedUserIds].some((id) => !/^-?\d{1,20}$/.test(id))) {
    return { error: "TELEGRAM_ALLOWED_CHAT_IDS y TELEGRAM_ALLOWED_USER_IDS tienen que ser ids numéricos" };
  }
  return { token, allowedChatIds, allowedUserIds };
}

type Sent = { chatId: string; messageId: number };
type TelegramState = { offset: number; notified: Record<string, Sent[]> };

type TelegramUpdate = {
  update_id: number;
  callback_query?: {
    id: string;
    from: { id: number; first_name?: string; username?: string };
    data?: string;
    message?: { message_id: number; chat: { id: number } };
  };
};

export type TelegramDeps = {
  config: TelegramConfig;
  approvalsStore: ApprovalsStore;
  service: Pick<ActionService, "approve" | "reject">;
  storageDir: string;
  timeZone?: string | undefined;
  fetchFn?: typeof fetch | undefined;
  baseUrl?: string | undefined;
  now?: (() => Date) | undefined;
};

export class TelegramApiError extends Error {
  override name = "TelegramApiError";
}

/** Texto plano (sin parse_mode): lo que escribió el asistente no puede dar formato ni enlaces. */
export function describeForTelegram(action: PendingAction, timeZone?: string): string {
  const expiresAt = new Date(action.expiresAt).toLocaleString("es-CL", {
    ...(timeZone ? { timeZone } : {}),
    dateStyle: "short",
    timeStyle: "short",
  });
  if (action.type === "connector_call") {
    // El resumen lo arma el código con la herramienta y sus argumentos.
    const summary = (action.payload as { summary?: string }).summary ?? "";
    return `Acción de un conector
${summary.slice(0, 1500)}${summary.length > 1500 ? "…" : ""}

Vence: ${expiresAt}`;
  }
  const network = NETWORK_LABEL[networkOf(action)] ?? networkOf(action);
  const payload = action.payload as { text?: string; to?: string; imageMediaId?: string; videoMediaId?: string };
  const what =
    action.type === "send_message" ? `Mensaje de ${network} a +${payload.to ?? "?"}` : `Publicación en ${network}`;
  const media = payload.videoMediaId ? "\n(con video)" : payload.imageMediaId ? "\n(con imagen)" : "";
  const text = (payload.text ?? "").slice(0, 1500);
  const expires = new Date(action.expiresAt).toLocaleString("es-CL", {
    ...(timeZone ? { timeZone } : {}),
    dateStyle: "short",
    timeStyle: "short",
  });
  return `${what}${media}\n\n${text}${(payload.text ?? "").length > 1500 ? "…" : ""}\n\nVence: ${expires}`;
}

export function createTelegramApprovals(deps: TelegramDeps) {
  const fetchFn = deps.fetchFn ?? fetch;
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

  const buttons = (action: PendingAction) => ({
    inline_keyboard: [
      [
        { text: "Aprobar", callback_data: `a:${action.id}:${action.payloadHash.slice(0, HASH_PREFIX)}` },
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

  async function answer(queryId: string, text: string): Promise<void> {
    await call("answerCallbackQuery", { callback_query_id: queryId, text }).catch(() => undefined);
  }

  /** Procesa una pulsación. Devuelve el resultado, para los tests y el registro. */
  async function handleCallback(query: NonNullable<TelegramUpdate["callback_query"]>): Promise<string> {
    const chatId = query.message ? String(query.message.chat.id) : "";
    if (!allowedUsers.has(String(query.from.id)) || !allowedChats.has(chatId)) {
      await answer(query.id, "No tenés permiso para decidir esta acción.");
      return "unauthorized";
    }
    const match = /^([ar]):([\w-]{1,64}):([0-9a-f]{16})$/.exec(query.data ?? "");
    if (!match) {
      await answer(query.id, "Botón no reconocido.");
      return "invalid";
    }
    const [, verb, id, prefix] = match as unknown as [string, "a" | "r", string, string];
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
    const decided = verb === "a" ? await deps.service.approve(id, options) : await deps.service.reject(id, options);
    await answer(query.id, verb === "a" ? "Aprobada" : "Rechazada");
    // Se cierra aquí mismo; notifyPending ya no tiene que tocarla.
    let sent: Sent[] = [];
    await updateState((state) => {
      sent = state.notified[id] ?? [];
      delete state.notified[id];
    }).catch(() => undefined);
    const label = verb === "a" ? `Aprobada por ${name}. Se publica desde el panel o a la hora programada.` : `Rechazada por ${name}.`;
    const targets = sent.length ? sent : query.message ? [{ chatId, messageId: query.message.message_id }] : [];
    await closeMessages(targets, `${describeForTelegram(decided, deps.timeZone)}\n\n${label}`);
    return verb === "a" ? "approved" : "rejected";
  }

  /** Una vuelta de getUpdates (long poll de hasta `timeoutSeconds`). */
  async function pollOnce(timeoutSeconds = 0, signal?: AbortSignal): Promise<string[]> {
    const { offset } = await readJsonFile<TelegramState>(statePath, { offset: 0, notified: {} });
    const updates = await call<TelegramUpdate[]>(
      "getUpdates",
      { offset, timeout: timeoutSeconds, allowed_updates: ["callback_query"] },
      signal,
    );
    const results: string[] = [];
    for (const update of updates) {
      if (update.callback_query) {
        results.push(await handleCallback(update.callback_query).catch((error: unknown) => {
          void answer(update.callback_query?.id ?? "", "No se pudo registrar la decisión.");
          return `error: ${error instanceof Error ? error.message : String(error)}`;
        }));
      }
      await updateState((s) => {
        s.offset = Math.max(s.offset, update.update_id + 1);
      });
    }
    return results;
  }

  /** Arranca el bot: long poll de pulsaciones y revisión de pendientes cada `notifyMs`. */
  function start(options: { notifyMs?: number; log?: (message: string) => void } = {}): () => void {
    const log = options.log ?? ((message: string) => console.error(`[social-pilot telegram] ${message}`));
    const controller = new AbortController();
    const timer = setInterval(() => {
      notifyPending().catch((error: unknown) => log(error instanceof Error ? error.message : String(error)));
    }, options.notifyMs ?? 10_000);
    timer.unref();
    void (async () => {
      while (!controller.signal.aborted) {
        try {
          for (const result of await pollOnce(25, controller.signal)) {
            if (result !== "approved" && result !== "rejected") log(`pulsación ignorada: ${result}`);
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

  return { notifyPending, pollOnce, handleCallback, start };
}
