/** Lo que se dice en voz alta: los avisos del sistema, solo su primera frase (los pasos quedan en el panel). */
export function spokenNotice(notification: { kind: string; title: string }): string {
  if (notification.kind !== 'system') return `Recordatorio: ${notification.title}`;
  const first = notification.title.split(/(?<=\.)\s/)[0] ?? notification.title;
  return `${first} Te dejé los pasos en el panel.`;
}
