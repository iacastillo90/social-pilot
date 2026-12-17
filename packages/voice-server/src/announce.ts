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
