/**
 * Órdenes frecuentes que se atienden sin el modelo: la hora, la fecha, el
 * volumen y "para". Solo reglas sobre la frase completa (nada de modelos): si
 * la frase no es claramente una de estas, no hay atajo y responde el LLM.
 *
 * La idea (frases cerradas reconocidas con plantillas, antes de llamar a un
 * modelo) viene de Speech-to-Phrase y hassil de Home Assistant (Apache-2.0);
 * el código es propio.
 */

export type QuickIntent =
  | { kind: 'time' }
  | { kind: 'date' }
  /** Volumen exacto de 0 a 100 (0 es silencio). */
  | { kind: 'volume_set'; level: number }
  /** Subir o bajar a partir del volumen actual. */
  | { kind: 'volume_step'; delta: number }
  /** Callar lo que suena o cancelar lo que se pidió. */
  | { kind: 'stop' };

export type QuickIntentsConfig = {
  /** Zona horaria de la persona, para la hora y la fecha. */
  timeZone: string;
};

/** Cuánto sube o baja "sube el volumen". */
export const VOLUME_STEP = 20;

/** Minúsculas, sin tildes ni signos, con un solo espacio entre palabras. */
export function normalizePhrase(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/%/g, ' por ciento ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Palabras de cortesía al principio o al final que no cambian la orden. */
const COURTESY_START = /^(?:(?:oye|oiga|hey|ey|por favor|porfa|disculpa|perdon)\s+)+/;
const COURTESY_END = /(?:\s+(?:por favor|porfa|gracias|ya))+$/;

const TIME = /^(?:que hora es|que horas son|(?:me )?(?:dices|dirias|das|puedes decir(?:me)?) (?:que )?hora es|(?:me )?(?:dices|das|dime|decime) la hora|dime que hora es|sabes (?:que )?hora es|tienes (?:la )?hora|la hora)$/;
const DATE = /^(?:que dia es(?: hoy)?|hoy que dia es|a que (?:dia|fecha) estamos(?: hoy)?|en que (?:dia|fecha) estamos(?: hoy)?|que fecha es(?: hoy)?|cual es la fecha(?: de hoy)?|(?:dime|decime) (?:que dia es hoy|la fecha(?: de hoy)?))$/;
const STOP = /^(?:ya )?(?:para|parale|detente|basta|callate|calla|cancela|cancelalo|olvidalo|stop|no importa olvidalo)$/;
const MUTE = /^(?:silencio|silencia(?:lo)?(?: el (?:equipo|parlante|volumen))?|quita(?:le)? el (?:sonido|volumen)|sin volumen|mutea(?:lo)?|mute)$/;
const UP = /^(?:sube(?:le)?|subi(?:le)?|aumenta(?:le)?|mas) (?:(?:el|un poco el|un poco de) )?volumen(?: un poco)?(?: mas)?$|^(?:mas volumen|mas fuerte|habla mas fuerte|subele un poco)$/;
const DOWN = /^(?:baja(?:le)?|bajale|disminuye(?:le)?|menos) (?:(?:el|un poco el|un poco de) )?volumen(?: un poco)?(?: mas)?$|^(?:menos volumen|mas bajo|habla mas bajo|bajale un poco)$/;
const SET = /^(?:(?:pon|pone|deja|sube|subi|baja|cambia|ajusta)(?:le)? )?(?:el )?volumen (?:al|a|en) (.+?)(?: por ciento)?$/;

const NUMBER_WORDS: Record<string, number> = {
  cero: 0,
  diez: 10,
  quince: 15,
  veinte: 20,
  veinticinco: 25,
  treinta: 30,
  cuarenta: 40,
  cincuenta: 50,
  sesenta: 60,
  setenta: 70,
  setentaicinco: 75,
  ochenta: 80,
  noventa: 90,
  cien: 100,
  maximo: 100,
  tope: 100,
  minimo: 0,
};

function parseLevel(raw: string): number | undefined {
  const word = raw.replace(/^(?:el|lo) /, '').replace(/ y /g, 'i').replace(/\s+/g, '');
  const value = /^\d{1,3}$/.test(word) ? Number(word) : NUMBER_WORDS[word];
  return value !== undefined && value >= 0 && value <= 100 ? value : undefined;
}

/**
 * La orden que dice la frase, o undefined si no es claramente una de las de
 * atajo. La frase tiene que coincidir entera: "para qué sirve esto" no es "para".
 */
export function matchQuickIntent(text: string): QuickIntent | undefined {
  const phrase = normalizePhrase(text).replace(COURTESY_START, '').replace(COURTESY_END, '');
  if (!phrase || phrase.length > 60) return undefined;
  if (STOP.test(phrase)) return { kind: 'stop' };
  if (TIME.test(phrase)) return { kind: 'time' };
  if (DATE.test(phrase)) return { kind: 'date' };
  if (MUTE.test(phrase)) return { kind: 'volume_set', level: 0 };
  const set = SET.exec(phrase);
  if (set) {
    const level = parseLevel(set[1] as string);
    return level === undefined ? undefined : { kind: 'volume_set', level };
  }
  if (UP.test(phrase)) return { kind: 'volume_step', delta: VOLUME_STEP };
  if (DOWN.test(phrase)) return { kind: 'volume_step', delta: -VOLUME_STEP };
  return undefined;
}

function parts(at: Date, timeZone: string, options: Intl.DateTimeFormatOptions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('es', { timeZone, ...options }).formatToParts(at)) out[part.type] = part.value;
  return out;
}

/** "Son las 15:04." en la zona de la persona (reloj de 24 horas). */
export function sayTime(at: Date, timeZone: string): string {
  const p = parts(at, timeZone, { hour: 'numeric', minute: '2-digit', hourCycle: 'h23' });
  const hour = Number(p.hour);
  return hour === 1 ? `Es la 1:${p.minute}.` : `Son las ${hour}:${p.minute}.`;
}

/** "Hoy es sábado 26 de diciembre de 2026." en la zona de la persona. */
export function sayDate(at: Date, timeZone: string): string {
  const p = parts(at, timeZone, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return `Hoy es ${p.weekday} ${p.day} de ${p.month} de ${p.year}.`;
}

export function sayVolume(level: number): string {
  if (level === 0) return 'Listo, en silencio.';
  return level === 100 ? 'Volumen al máximo.' : `Volumen al ${level}.`;
}

function isOff(value: string | undefined): boolean {
  return ['off', '0', 'false', 'no'].includes(value?.trim().toLowerCase() ?? '');
}

/**
 * `VOICE_QUICK_INTENTS=off` apaga el atajo (encendido por defecto). La zona
 * horaria es la del asistente (`SOCIAL_PILOT_TIMEZONE`, por defecto America/Santiago).
 */
export function quickIntentsFromEnv(env: NodeJS.ProcessEnv, timeZone: string | undefined): QuickIntentsConfig | undefined {
  if (isOff(env.VOICE_QUICK_INTENTS)) return undefined;
  const zone = timeZone?.trim() || 'America/Santiago';
  try {
    new Intl.DateTimeFormat('es', { timeZone: zone });
  } catch {
    throw new Error(`Zona horaria inválida para la voz: ${zone}`);
  }
  return { timeZone: zone };
}
