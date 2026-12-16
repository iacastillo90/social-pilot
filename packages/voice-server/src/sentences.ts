/**
 * Corta el texto que el LLM va escribiendo en frases completas, para empezar a
 * hablar la primera mientras se escribe el resto. Evita trozos muy cortos (se
 * juntan con la siguiente) y muy largos (se cortan en una coma o un espacio).
 */

const ABBREVIATIONS = new Set(["sr", "sra", "srta", "dr", "dra", "ing", "lic", "etc", "ej", "p", "pág", "núm", "aprox", "av", "ud", "uds", "vs"]);

export type SentenceSplitterOptions = { minChars?: number; maxChars?: number };

export class SentenceSplitter {
  private buffer = "";
  private readonly minChars: number;
  private readonly maxChars: number;

  constructor(options: SentenceSplitterOptions = {}) {
    this.minChars = options.minChars ?? 20;
    this.maxChars = options.maxChars ?? 240;
  }

  /** Agrega texto y devuelve las frases que ya quedaron completas. */
  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];
    for (;;) {
      const cut = this.findCut();
      if (cut === -1) break;
      const sentence = this.buffer.slice(0, cut).trim();
      this.buffer = this.buffer.slice(cut);
      if (sentence) out.push(sentence);
    }
    return out;
  }

  /** Lo que quedó al terminar la respuesta. */
  flush(): string[] {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest ? [rest] : [];
  }

  private findCut(): number {
    const text = this.buffer;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i] as string;
      if (ch === "\n") {
        if (i + 1 >= this.minChars || text.slice(0, i).trim() === "") return i + 1;
        continue;
      }
      if (!".!?…;:".includes(ch)) continue;
      const next = text[i + 1];
      // Hace falta ver el carácter siguiente: "3.5" o "..." todavía no son un corte.
      if (next === undefined) return -1;
      if (!/\s/.test(next)) continue;
      if (i + 1 < this.minChars) continue;
      if (ch === "." && this.isAbbreviation(i)) continue;
      if ((ch === ";" || ch === ":") && i + 1 < this.maxChars / 2) continue;
      return i + 1;
    }
    if (text.length > this.maxChars) {
      const window = text.slice(0, this.maxChars);
      const comma = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "));
      if (comma >= this.minChars) return comma + 1;
      const space = window.lastIndexOf(" ");
      return space >= this.minChars ? space + 1 : this.maxChars;
    }
    return -1;
  }

  private isAbbreviation(dot: number): boolean {
    const word = /([\p{L}]+)$/u.exec(this.buffer.slice(0, dot))?.[1]?.toLowerCase();
    return word !== undefined && (ABBREVIATIONS.has(word) || word.length === 1);
  }
}

/** Quita marcas de formato que un sintetizador leería en voz alta. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "el enlace")
    .replace(/[*_`#>~|]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}
