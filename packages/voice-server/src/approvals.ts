import {
  runsOnApproval,
  unreportedOutcomes,
  type ActionOutcome,
  type ActionService,
  type ActionType,
  type ApprovalsStore,
  type DeviceRegistry,
  type PendingAction,
} from '@social-pilot/core';

/** Lo que un dispositivo necesita para aprobar una acción de la cola sin pantalla. */
export type PendingSummary = {
  id: string;
  type: string;
  /** Texto que se dice en voz alta antes de aprobar. */
  summary: string;
  /** Lo que se escuchó: si la acción cambió después, la decisión se rechaza. */
  payloadHash: string;
};

export type PendingSnapshot = { count: number; action: PendingSummary | null };

export interface DeviceApprovals {
  /** Cuántas acciones esperan y la más vieja. */
  next(): Promise<PendingSnapshot>;
  /** Aprueba o rechaza en nombre del humano que apretó el botón del dispositivo. */
  decide(id: string, decision: 'approve' | 'reject', payloadHash: string, deviceId: string): Promise<'approved' | 'rejected'>;
  /** Cómo terminó lo que se aprobó desde este dispositivo y todavía no se le contó. */
  outcomes?(deviceId: string): Promise<DeviceOutcome[]>;
  /** Anota que el dispositivo ya lo dijo. */
  reported?(id: string): Promise<void>;
}

export type DeviceOutcome = { id: string } & ActionOutcome;

const SUMMARY_MAX = 280;

const TYPE_LABELS: Record<string, string> = {
  publish_post: 'una publicación',
  send_message: 'un mensaje de WhatsApp',
  message_reply: 'una respuesta a un mensaje',
  profile_update: 'un cambio de perfil',
  connector_call: 'una acción de un conector',
};

const NETWORK_NAMES: Record<string, string> = {
  linkedin: 'LinkedIn',
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  telegram: 'Telegram',
  bluesky: 'Bluesky',
};

function clip(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > SUMMARY_MAX ? `${clean.slice(0, SUMMARY_MAX - 1).trimEnd()}…` : clean;
}

/** Frase corta con el contenido de la acción, para decirla antes de aprobar. */
export function describePending(action: Pick<PendingAction, 'type' | 'payload'>): string {
  if (action.type === 'connector_call') {
    // "Calendario · create_event" y sus argumentos: lo arma el código, no el modelo.
    const summary = (action.payload as { summary?: unknown } | undefined)?.summary;
    return `una acción de ${typeof summary === 'string' && summary.trim() ? clip(summary.replace(/\n/g, '; ')) : 'un conector'}`;
  }
  const label = TYPE_LABELS[action.type] ?? 'una acción';
  const payload = action.payload as { text?: unknown; network?: unknown } | undefined;
  // Un mensaje ya dice "de WhatsApp"; una publicación dice en qué red sale.
  const network =
    action.type !== 'send_message' && typeof payload?.network === 'string' ? ` en ${NETWORK_NAMES[payload.network] ?? payload.network}` : '';
  const text = typeof payload?.text === 'string' && payload.text.trim() ? `: ${clip(payload.text)}` : '';
  return `${label}${network}${text}`;
}

/** Lo que se dice antes de decidir: qué es y qué pasa al mantener apretado el botón. */
export function approvalPrompt(action: Pick<PendingSummary, 'type' | 'summary'>, count: number): string {
  const more = count > 1 ? ` Hay ${count} esperando.` : '';
  const runs = runsOnApproval({ type: action.type as ActionType });
  const approve = !runs
    ? 'aprobarla'
    : action.type === 'connector_call'
      ? 'aprobarla y ejecutarla ahora,'
      : 'aprobarla y publicarla ahora,';
  return `Para aprobar, ${action.summary}.${more} Mantené apretado Aprobar para ${approve} o Rechazar para descartarla.`;
}

/**
 * Aprobación física (T7) y estado de la cola para el dispositivo (T8). Nunca crea
 * ni modifica acciones: solo aprueba o rechaza una pendiente por su id y su hash,
 * y cada decisión queda en la auditoría con el nombre del dispositivo. No ejecuta:
 * deja el pedido en la cola y la API, que tiene las credenciales, lo toma.
 */
export function createDeviceApprovals(deps: {
  approvalsStore: ApprovalsStore;
  service: Pick<ActionService, 'approve' | 'reject'>;
  devices: Pick<DeviceRegistry, 'list'>;
  now?: () => Date;
}): DeviceApprovals {
  const now = deps.now ?? (() => new Date());
  return {
    async next() {
      const at = now().getTime();
      const pending = (await deps.approvalsStore.list('pending'))
        .filter((a) => new Date(a.expiresAt).getTime() > at)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const first = pending[0];
      return {
        count: pending.length,
        action: first
          ? { id: first.id, type: first.type, summary: describePending(first), payloadHash: first.payloadHash }
          : null,
      };
    },
    async decide(id, decision, payloadHash, deviceId) {
      const device = (await deps.devices.list()).find((d) => d.id === deviceId);
      if (!device) throw new Error('El dispositivo ya no está registrado');
      const by = `${device.name} (dispositivo)`;
      const options = { by, expectedHash: payloadHash };
      const action = decision === 'approve'
        ? await deps.service.approve(id, { ...options, execute: { channel: 'voice', ref: deviceId } })
        : await deps.service.reject(id, options);
      return action.status === 'approved' ? 'approved' : 'rejected';
    },
    async outcomes(deviceId) {
      return unreportedOutcomes(await deps.approvalsStore.list(), 'voice', now())
        .filter(({ action }) => action.requestedFrom?.ref === deviceId)
        .map(({ action, outcome }) => ({ id: action.id, ...outcome }));
    },
    async reported(id) {
      await deps.approvalsStore.markOutcomeReported(id);
    },
  };
}
