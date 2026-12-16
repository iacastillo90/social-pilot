/**
 * @experimental No está conectado a la cola. Usa la Cloud API oficial (networks/whatsapp.ts).
 * ADVERTENCIA: Este adapter usa Evolution API (Baileys),
 * NO es la Cloud API oficial de WhatsApp/Meta.
 * Ver types.ts para detalles legales.
 */

import type {
  EvolutionAdapter,
  EvolutionAdapterConfig,
  EvolutionPublishInput,
  EvolutionPublishResult,
} from "./types.js";

export class EvolutionAdapterImpl implements EvolutionAdapter {
  constructor(private readonly config: EvolutionAdapterConfig) {
    if (!config.baseUrl || !config.apiKey || !config.instanceName) {
      throw new Error("EvolutionAdapter requiere baseUrl, apiKey e instanceName");
    }
  }

  private getFetch(): typeof fetch {
    return this.config.fetchFn ?? fetch;
  }

  private getBaseUrl(): string {
    return this.config.baseUrl.replace(/\/$/, "");
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const fetchImpl = this.getFetch();
    const url = `${this.getBaseUrl()}${path}`;
    const headers: Record<string, string> = {
      apikey: this.config.apiKey,
      "Content-Type": "application/json",
    };

    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs ?? 30_000);
    init.signal = controller.signal;

    try {
      const res = await fetchImpl(url, init);
      clearTimeout(timeout);

      if (!res.ok) {
        const errorText = await res.text().catch(() => "");
        throw new Error(`Evolution API request failed (${res.status}): ${errorText || res.statusText}`);
      }

      return res.json() as Promise<T>;
    } finally {
      clearTimeout(timeout);
    }
  }

  private toBase64(bytes: Uint8Array): string {
    if (typeof btoa === "function") {
      const binary = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
      return btoa(binary);
    }
    return Buffer.from(bytes).toString("base64");
  }

  async publish(input: EvolutionPublishInput): Promise<EvolutionPublishResult> {
    const { to, text, media } = input;

    if (!/^\d{10,15}$/.test(to)) {
      throw new Error(`Número destino inválido: ${to}. Formato: 5491123456789 (sin + ni espacios)`);
    }

    if (media) {
      const base64 = `data:${media.contentType};base64,${this.toBase64(media.bytes)}`;
      const res = await this.request<{ key: { id: string } }>(
        "POST",
        `/message/sendMedia/${this.config.instanceName}`,
        {
          number: to,
          mediatype: this.getMediaType(media.contentType),
          media: base64,
          fileName: media.filename ?? "file",
          caption: media.caption ?? text,
        },
      );
      return { messageId: res.key.id, status: "sent" };
    }

    const res = await this.request<{ key: { id: string } }>(
      "POST",
      `/message/sendText/${this.config.instanceName}`,
      {
        number: to,
        text,
      },
    );
    return { messageId: res.key.id, status: "sent" };
  }

  private getMediaType(contentType: string): string {
    if (contentType.startsWith("image/")) return "image";
    if (contentType.startsWith("video/")) return "video";
    if (contentType.startsWith("audio/")) return "audio";
    return "document";
  }
}

export function createEvolutionAdapter(config: EvolutionAdapterConfig): EvolutionAdapter {
  return new EvolutionAdapterImpl(config);
}

export type {
  EvolutionAdapter,
  EvolutionAdapterConfig,
  EvolutionPublishInput,
  EvolutionPublishResult,
} from "./types.js";