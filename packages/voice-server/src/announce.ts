/**
 * Lo que se dice en voz alta de un aviso. Un recordatorio, con su texto. El
 * resultado de una rutina, su primera línea y que el resto está en el panel. Un
 * aviso del sistema con pasos, solo la primera frase; uno corto, entero.
 */
export function spokenNotice(notification: { kind: string; title: string }): string {
  if (notification.kind === 'routine') return `${notification.title.replace(/[.…]+$/, '')}. El resultado completo está en el panel.`;
  if (notification.kind !== 'system') return `Recordatorio: ${notification.title}`;
  const [first, ...rest] = notification.title.split(/(?<=\.)\s/);
  return rest.length ? `${first} Te dejé los pasos en el panel.` : notification.title;
}

/**
 * Lo que el equipo dice al volver: sin conexión solo pudo sonar una campana, así
 * que ahora dice qué era. Hasta cinco textos; del resto, cuántos más.
 */
export function offlineNotice(texts: readonly string[]): string | null {
  const items = texts.map((t) => t.trim().replace(/[.…]+$/, '')).filter(Boolean);
  if (items.length === 0) return null;
  if (items.length === 1) return `Mientras no tenía conexión sonó un recordatorio: ${items[0]}.`;
  const shown = items.slice(0, 5);
  const more = items.length - shown.length;
  const list = more > 0 ? `${shown.join('; ')} y ${more} más` : `${shown.slice(0, -1).join('; ')} y ${shown.at(-1)}`;
  return `Mientras no tenía conexión sonaron ${items.length} recordatorios: ${list}.`;
}

type Notice = { id: string; kind: string; title: string; refId?: string };

export type AnnouncerOptions = {
  canAnnounce: () => boolean;
  /** Reclama los avisos vencidos: cada uno se entrega una sola vez. */
  claim: () => Promise<Notice[]>;
  /** Dice uno y espera a que termine; devuelve en cuántos equipos empezó a sonar. `reminderId`, si es un recordatorio. */
  announce: (id: string, text: string, reminderId?: string) => Promise<number>;
};

/**
 * Dice los avisos vencidos de a uno. Decir uno lleva lo que dura el audio: si en
 * ese tiempo la persona empieza a hablar, los que no sonaron (ya reclamados)
 * quedan para la próxima vez que haya un equipo libre en lugar de perderse.
 */
export function createAnnouncer(options: AnnouncerOptions): () => Promise<void> {
  const waiting: Notice[] = [];
  let running = false;
  return async () => {
    if (running || !options.canAnnounce()) return;
    running = true;
    try {
      waiting.push(...(await options.claim()));
      for (let next = waiting[0]; next; next = waiting[0]) {
        if ((await options.announce(next.id, spokenNotice(next), next.kind === 'reminder' ? next.refId : undefined)) === 0) {
          // Falló con un equipo libre: pasa al final para no trabar a los demás.
          if (options.canAnnounce()) waiting.push(...waiting.splice(0, 1));
          return;
        }
        waiting.shift();
      }
    } finally {
      running = false;
    }
  };
}
