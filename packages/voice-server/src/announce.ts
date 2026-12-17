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
