/**
 * ADVERTENCIA: Este adapter usa Evolution API (Baileys/whatsapp-web.js),
 * lo cual NO es la Cloud API oficial de WhatsApp/Meta.
 * 
 * - No tiene costos por mensaje (usa WhatsApp Web protocol)
 * - PERO viola los Términos de Servicio de WhatsApp
 * - Úsalo bajo tu propio riesgo y solo para cuentas personales
 * - Para uso comercial/producción, usa la Cloud API oficial (adapter whatsapp/)
 */

export type EvolutionPublishInput = {
  /** Número destino en formato internacional sin + ni espacios: 5491123456789 */
  to: string;
  /** Texto del mensaje */
  text: string;
  /** Opcional: archivo multimedia (imagen, video, documento, audio) */
  media?: {
    bytes: Uint8Array;
    contentType: string; // image/*, video/*, application/*, audio/*
    filename?: string;
    caption?: string;
  };
};

export type EvolutionPublishResult = {
  messageId: string;
  status: "sent" | "queued" | "failed";
};

export interface EvolutionAdapterConfig {
  /** URL base de tu instancia Evolution API (ej: https://evolution.midominio.com) */
  baseUrl: string;
  /** API Key de tu instancia Evolution (header apikey) */
  apiKey: string;
  /** Nombre de la instancia en Evolution (ej: "default") */
  instanceName: string;
  fetchFn?: typeof fetch;
  /** Timeout en ms para requests (default 30000) */
  timeoutMs?: number;
}

export interface EvolutionAdapter {
  publish(input: EvolutionPublishInput): Promise<EvolutionPublishResult>;
}