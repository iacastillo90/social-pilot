import crypto from "node:crypto";
import path from "node:path";

import { readJsonFile, withFileLock, writeJsonFile } from "@social-pilot/core";

/**
 * Quién puede conversar con el asistente por Telegram, además de los usuarios
 * de TELEGRAM_ALLOWED_USER_IDS.
 *
 * Quien le escribe al bot por primera vez en privado recibe un código de
 * emparejamiento y no entra hasta que alguien con acceso al panel lo aprueba
 * (idea de OpenClaw). El código dura una hora, cada cuenta tiene uno a la vez y
 * hay un tope de solicitudes abiertas, así un desconocido no puede llenar el
 * disco ni inundar el panel. Emparejar da acceso al chat; aprobar publicaciones
 * con los botones sigue reservado a los usuarios y chats del entorno.
 */

export const PAIRING_CODE_TTL_MS = 60 * 60_000;
export const MAX_PAIRING_REQUESTS = 20;
export const MAX_PAIRED_ACCOUNTS = 20;
/** Sin letras ni números que se confunden (0/O, 1/I/L). */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_PATTERN = /^[A-HJKMNP-Z2-9]{8}$/;

export type TelegramAccount = {
  userId: string;
  chatId: string;
  name: string;
  username?: string | undefined;
};

/** Cómo está el bot, para el panel. `error` explica una configuración incompleta. */
export type TelegramStatus = { enabled: boolean; approvals: boolean; chat: boolean; error?: string | undefined };

export type PairingRequest = TelegramAccount & { code: string; createdAt: string; expiresAt: string };
export type PairedAccount = TelegramAccount & { pairedAt: string; pairedBy: string };

type AccessState = { requests: PairingRequest[]; paired: PairedAccount[] };

export class PairingNotFoundError extends Error {
  override name = "PairingNotFoundError";
}

export class PairingLimitError extends Error {
  override name = "PairingLimitError";
}

/** Normaliza lo que la persona tipea ("abcd-2345", "ABCD 2345") al formato guardado. */
export function normalizePairingCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, "");
  return CODE_PATTERN.test(code) ? code : null;
}

/** "ABCD2345" → "ABCD-2345", como se muestra. */
export function formatPairingCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function newCode(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join("");
}

function clean(account: TelegramAccount): TelegramAccount {
  return {
    userId: account.userId,
    chatId: account.chatId,
    // Lo escribe la persona en su perfil de Telegram: se corta y se limpia antes de guardarlo.
    name: account.name.replace(/\p{Cc}/gu, " ").trim().slice(0, 60) || account.userId,
    ...(account.username ? { username: account.username.replace(/[^\w]/g, "").slice(0, 32) } : {}),
  };
}

export function createTelegramAccessStore(options: { storageDir: string; now?: () => Date }) {
  const file = path.join(options.storageDir, "telegram-access.json");
  const now = options.now ?? (() => new Date());

  const read = async (): Promise<AccessState> => {
    const state = await readJsonFile<AccessState>(file, { requests: [], paired: [] });
    const at = now().getTime();
    return { paired: state.paired ?? [], requests: (state.requests ?? []).filter((r) => Date.parse(r.expiresAt) > at) };
  };

  const update = <T>(fn: (state: AccessState) => T | Promise<T>): Promise<T> =>
    withFileLock(file, async () => {
      const state = await read();
      const result = await fn(state);
      await writeJsonFile(file, state);
      return result;
    });

  return {
    /** Solicitudes vigentes y cuentas emparejadas. */
    list: read,

    async isPaired(userId: string): Promise<boolean> {
      return (await read()).paired.some((p) => p.userId === userId);
    },

    /**
     * Devuelve el código vigente de esta cuenta o crea uno. `fresh` dice si es
     * nuevo, para no repetirle el mensaje a quien insiste.
     */
    request(account: TelegramAccount): Promise<{ request: PairingRequest; fresh: boolean }> {
      return update((state) => {
        const existing = state.requests.find((r) => r.userId === account.userId);
        if (existing) return { request: existing, fresh: false };
        if (state.requests.length >= MAX_PAIRING_REQUESTS) throw new PairingLimitError("Hay demasiadas solicitudes abiertas.");
        const at = now();
        const taken = new Set(state.requests.map((r) => r.code));
        let code = newCode();
        while (taken.has(code)) code = newCode();
        const request: PairingRequest = {
          ...clean(account),
          code,
          createdAt: at.toISOString(),
          expiresAt: new Date(at.getTime() + PAIRING_CODE_TTL_MS).toISOString(),
        };
        state.requests.push(request);
        return { request, fresh: true };
      });
    },

    /** Aprueba un código: la cuenta queda emparejada y la solicitud se borra. */
    approve(input: string, by: string): Promise<PairedAccount> {
      return update((state) => {
        const code = normalizePairingCode(input);
        const request = code ? state.requests.find((r) => r.code === code) : undefined;
        if (!request) throw new PairingNotFoundError("Ese código no existe o ya venció.");
        state.requests = state.requests.filter((r) => r !== request);
        const others = state.paired.filter((p) => p.userId !== request.userId);
        if (others.length >= MAX_PAIRED_ACCOUNTS) throw new PairingLimitError(`Se pueden emparejar hasta ${MAX_PAIRED_ACCOUNTS} cuentas.`);
        const { code: _code, createdAt: _created, expiresAt: _expires, ...account } = request;
        const paired: PairedAccount = { ...account, pairedAt: now().toISOString(), pairedBy: by.slice(0, 60) };
        state.paired = [...others, paired];
        return paired;
      });
    },

    /** Descarta una solicitud sin emparejar. */
    reject(input: string): Promise<void> {
      return update((state) => {
        const code = normalizePairingCode(input);
        const before = state.requests.length;
        state.requests = state.requests.filter((r) => r.code !== code);
        if (state.requests.length === before) throw new PairingNotFoundError("Ese código no existe o ya venció.");
      });
    },

    /** Quita una cuenta emparejada: deja de poder conversar al instante. */
    revoke(userId: string): Promise<void> {
      return update((state) => {
        const before = state.paired.length;
        state.paired = state.paired.filter((p) => p.userId !== userId);
        if (state.paired.length === before) throw new PairingNotFoundError("Esa cuenta no está emparejada.");
      });
    },
  };
}

export type TelegramAccessStore = ReturnType<typeof createTelegramAccessStore>;
