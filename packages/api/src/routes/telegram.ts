import { z } from "zod";

import { readJson, send, type Route } from "../http.js";
import { formatPairingCode, type PairingRequest } from "../telegram-access.js";
import type { ApiContext } from "./context.js";

const approveSchema = z.object({ code: z.string().min(1).max(20) }).strict();

/**
 * Ajustes > Telegram: el estado del bot, las solicitudes de emparejamiento
 * (quien le escribió por primera vez y su código) y las cuentas emparejadas.
 * Aprobar un código es una decisión de la persona en el panel; el bot no puede
 * aprobarse a sí mismo. `/api/telegram`.
 */
export function telegramRoutes(ctx: ApiContext): Route {
  return async ({ req, res, method, parts }) => {
    if (parts[1] !== "telegram") return false;
    const { access, status } = ctx.requireTelegram();
    const [, , section, key] = parts;

    if (method === "GET" && !section) {
      const { requests, paired } = await access.list();
      send(res, 200, { ...status, requests: requests.map(present), paired });
      return true;
    }
    if (section === "pairing" && method === "POST" && !key) {
      const { code } = approveSchema.parse(await readJson(req));
      const account = await access.approve(code, "panel");
      ctx.logger.info("telegram account paired");
      send(res, 200, { paired: account });
      return true;
    }
    if (section === "pairing" && method === "DELETE" && key) {
      await access.reject(decodeURIComponent(key));
      send(res, 200, { ok: true });
      return true;
    }
    if (section === "paired" && method === "DELETE" && key) {
      await access.revoke(decodeURIComponent(key));
      ctx.logger.info("telegram account revoked");
      send(res, 200, { ok: true });
      return true;
    }
    return false;
  };
}

function present(request: PairingRequest): PairingRequest & { display: string } {
  return { ...request, display: formatPairingCode(request.code) };
}
