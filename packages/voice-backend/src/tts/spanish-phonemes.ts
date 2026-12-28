/**
 * Fonemas IPA del español neutro (seseo y yeísmo) escritos a partir del texto, con reglas.
 *
 * sherpa-onnx 2.x ya no trae espeak-ng (GPL): para Kokoro y Piper en español hay que darle
 * los fonemas hechos (`phonemeCodepoints`). La ortografía del español es casi fonética, así
 * que unas pocas reglas alcanzan: dígrafos (ch, ll, rr, qu, gu), c/g suaves, h muda, r simple
 * o múltiple, b/d/g suaves entre vocales, diptongos y acento según las reglas de tildes.
 * No es un diccionario: las palabras extranjeras salen como se leerían en español.
 */

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'á', 'é', 'í', 'ó', 'ú', 'ü']);
const ACCENTED: Record<string, string> = { á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u' };
const STRONG = new Set(['a', 'e', 'o']);

/** Palabras átonas: no llevan marca de acento (como en la lectura natural). */
const UNSTRESSED = new Set([
  'a', 'al', 'con', 'de', 'del', 'el', 'en', 'la', 'las', 'lo', 'los', 'me', 'mi', 'mis', 'nos', 'o', 'para',
  'pero', 'por', 'que', 'se', 'si', 'sin', 'su', 'sus', 'te', 'tu', 'tus', 'un', 'una', 'unas', 'unos', 'y', 'e',
  'u', 'le', 'les', 'ni', 'como', 'cuando', 'donde',
]);

const UNITS = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once',
  'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno',
  'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
const TENS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const HUNDREDS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos',
  'setecientos', 'ochocientos', 'novecientos'];

function below1000(n: number): string {
  if (n === 100) return 'cien';
  const parts: string[] = [];
  if (n >= 100) parts.push(HUNDREDS[Math.floor(n / 100)] as string);
  const rest = n % 100;
  if (rest > 0 || n === 0) {
    if (rest < 30) parts.push(UNITS[rest] as string);
    else parts.push(rest % 10 ? `${TENS[Math.floor(rest / 10)]} y ${UNITS[rest % 10]}` : (TENS[rest / 10] as string));
  }
  return parts.join(' ');
}

/** Un entero de 0 a 999 999 999 en palabras; más grande, se lee cifra por cifra. */
export function numberToSpanish(n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new Error(`Número no soportado: ${n}`);
  if (n >= 1e9) return String(n).split('').map((d) => UNITS[Number(d)]).join(' ');
  const millions = Math.floor(n / 1e6);
  const thousands = Math.floor((n % 1e6) / 1000);
  const rest = n % 1000;
  const apocope = (words: string): string => words.replace(/veintiuno$/, 'veintiún').replace(/uno$/, 'un');
  const parts: string[] = [];
  if (millions) parts.push(millions === 1 ? 'un millón' : `${apocope(below1000(millions))} millones`);
  if (thousands) parts.push(thousands === 1 ? 'mil' : `${apocope(below1000(thousands))} mil`);
  if (rest || parts.length === 0) parts.push(below1000(rest));
  return parts.join(' ');
}

type Unit = { ph: string; vowel?: { base: string; accent: boolean } };

/** Letras de una palabra (ya en minúsculas) a unidades fonéticas, sin acento todavía. */
function toUnits(word: string): Unit[] {
  const out: Unit[] = [];
  const at = (i: number): string => word[i] ?? '';
  const front = (c: string): boolean => 'eéií'.includes(c) && c !== '';
  for (let i = 0; i < word.length; i++) {
    const c = at(i);
    const next = at(i + 1);
    const prev = at(i - 1);
    if (VOWELS.has(c)) {
      if (c === 'ü') {
        out.push({ ph: 'w' });
        continue;
      }
      // "u" muda en que/qui y gue/gui.
      if (c === 'u' && (prev === 'q' || prev === 'g') && front(next)) continue;
      out.push({ ph: ACCENTED[c] ?? c, vowel: { base: ACCENTED[c] ?? c, accent: c in ACCENTED } });
      continue;
    }
    switch (c) {
      case 'c':
        if (next === 'h') {
          out.push({ ph: 'tʃ' });
          i++;
        } else out.push({ ph: front(next) ? 's' : 'k' });
        break;
      case 'l':
        if (next === 'l') {
          out.push({ ph: 'ʝ' });
          i++;
        } else out.push({ ph: 'l' });
        break;
      case 'r':
        if (next === 'r') {
          out.push({ ph: 'r' });
          i++;
        } else out.push({ ph: i === 0 || 'lns'.includes(prev) ? 'r' : 'ɾ' });
        break;
      case 'q':
        out.push({ ph: 'k' });
        break;
      case 'g':
        out.push({ ph: front(next) ? 'x' : 'ɡ' });
        break;
      case 'j':
        out.push({ ph: 'x' });
        break;
      case 'h':
        break;
      case 'ñ':
        out.push({ ph: 'ɲ' });
        break;
      case 'v':
        out.push({ ph: 'b' });
        break;
      case 'z':
        out.push({ ph: 's' });
        break;
      case 'x':
        out.push({ ph: 'k' }, { ph: 's' });
        break;
      case 'y':
        // "y" sola o al final suena como vocal i (hoy, muy, y).
        if (!VOWELS.has(next)) out.push({ ph: 'i', vowel: { base: 'i', accent: false } });
        else out.push({ ph: 'ʝ' });
        break;
      case 'w':
        out.push({ ph: 'w' });
        break;
      default:
        if (/[a-zç]/.test(c)) out.push({ ph: c === 'ç' ? 's' : c });
    }
  }
  return out;
}

/** b, d, g suaves (β, ð, ɣ) salvo al empezar la palabra o después de nasal (y d después de l). */
function softenStops(units: Unit[]): void {
  for (let i = 1; i < units.length; i++) {
    const unit = units[i] as Unit;
    const prev = (units[i - 1] as Unit).ph;
    if (prev === 'm' || prev === 'n') continue;
    if (unit.ph === 'b') unit.ph = 'β';
    else if (unit.ph === 'd' && prev !== 'l') unit.ph = 'ð';
    else if (unit.ph === 'ɡ') unit.ph = 'ɣ';
  }
}

/** Fonemas de una palabra, con la marca de acento ˈ antes de la vocal tónica. */
export function phonemizeWord(raw: string): string {
  const word = raw.toLowerCase().normalize('NFC');
  const units = toUnits(word);
  softenStops(units);

  // Núcleos: una vocal fuerte o tildada forma núcleo propio; i/u átonas se pegan a la vecina.
  const nuclei: number[][] = [];
  let current: number[] | null = null;
  let currentHasStrong = false;
  units.forEach((unit, index) => {
    if (!unit.vowel) {
      current = null;
      return;
    }
    const strong = STRONG.has(unit.vowel.base) || unit.vowel.accent;
    if (current && !(strong && currentHasStrong)) {
      current.push(index);
      currentHasStrong ||= strong;
    } else {
      current = [index];
      currentHasStrong = strong;
      nuclei.push(current);
    }
  });

  // Dentro de un diptongo, la vocal débil se vuelve semivocal (j, w).
  for (const nucleus of nuclei) {
    if (nucleus.length < 2) continue;
    const peak = nucleus.find((i) => {
      const v = (units[i] as Unit).vowel;
      return v && (v.accent || STRONG.has(v.base));
    }) ?? nucleus[nucleus.length - 1];
    for (const i of nucleus) {
      if (i === peak) continue;
      const unit = units[i] as Unit;
      if (unit.ph === 'i') unit.ph = 'j';
      else if (unit.ph === 'u') unit.ph = 'w';
    }
  }

  let stressed = -1;
  if (nuclei.length > 0 && !(nuclei.length === 1 && UNSTRESSED.has(word))) {
    const accented = nuclei.findIndex((n) => n.some((i) => (units[i] as Unit).vowel?.accent));
    if (accented >= 0) stressed = accented;
    else if (nuclei.length === 1) stressed = 0;
    else stressed = /[aeiouns]$/.test(word) ? nuclei.length - 2 : nuclei.length - 1;
    if (UNSTRESSED.has(word)) stressed = -1;
  }
  if (stressed >= 0) {
    const nucleus = nuclei[stressed] as number[];
    const peak = nucleus.find((i) => !['j', 'w'].includes((units[i] as Unit).ph)) ?? (nucleus[0] as number);
    (units[peak] as Unit).ph = `ˈ${(units[peak] as Unit).ph}`;
  }
  return units.map((u) => u.ph).join('');
}

const PUNCTUATION = new Set([',', '.', '!', '?', ';', ':']);

/**
 * Texto en español a frases de fonemas IPA, una por oración. Los números enteros se leen en
 * palabras; la puntuación que el modelo entiende (, . ! ? ; :) se conserva para las pausas.
 */
export function phonemizeSpanish(text: string): string[] {
  const normalized = text
    .normalize('NFC')
    .replace(/(\d)[.](?=\d{3}\b)/g, '$1')
    .replace(/\d+/g, (digits) => ` ${numberToSpanish(Number(digits))} `)
    .replace(/[¿¡«»"“”()[\]]/g, ' ')
    .replace(/[—–-]/g, ', ');
  const sentences: string[] = [];
  let words: string[] = [];
  const flush = (): void => {
    const sentence = words.join(' ').replace(/ ([,.!?;:])/g, '$1').trim();
    if (/\p{L}/u.test(sentence)) sentences.push(sentence);
    words = [];
  };
  for (const token of normalized.match(/[\p{L}]+|[,.!?;:]/gu) ?? []) {
    if (PUNCTUATION.has(token)) {
      words.push(token);
      if (token === '.' || token === '!' || token === '?') flush();
      continue;
    }
    words.push(phonemizeWord(token));
  }
  flush();
  return sentences;
}
