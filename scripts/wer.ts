/** Lo que no cambia el sentido de una transcripción no cuenta como error: mayúsculas, tildes y puntuación. La ñ sí cuenta. */
export function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/n\u0303/g, "ñ")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** Palabras cambiadas, agregadas o perdidas (distancia de edición) y total de palabras de la referencia. */
export function wordErrors(reference: string, heard: string): { errors: number; words: number } {
  const ref = normalizeWords(reference);
  const hyp = normalizeWords(heard);
  let previous = hyp.map((_, i) => i + 1);
  previous.unshift(0);
  for (const [i, word] of ref.entries()) {
    const row = [i + 1];
    for (const [j, other] of hyp.entries()) {
      row.push(Math.min((previous[j] as number) + (word === other ? 0 : 1), (previous[j + 1] as number) + 1, (row[j] as number) + 1));
    }
    previous = row;
  }
  return { errors: previous[hyp.length] as number, words: ref.length };
}

/** Percentil por rango más cercano. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] as number;
}
