import { normalizePhrase } from './quick-intents.js';

/**
 * Pedidos de cámara dichos en voz alta. Los reconoce esta regla, no el modelo:
 * la cámara solo se usa porque la persona lo dijo, y ni un correo, ni una
 * página, ni el propio modelo pueden pedirlo. Ante la duda no hay pedido y
 * responde el asistente como siempre.
 */
export type CameraIntent = 'look' | 'greeting_on' | 'greeting_off';

/** Se mira tramo por tramo: "mira, esto no funciona" no es "mira esto". */
const CLAUSES = /[,.;:?!¿¡…\n]+/;
const COURTESY = /^(?:(?:oye|oiga|hey|ey|hola|pilot|por favor|porfa|a ver|ahora|y|bueno|dale|ok|puedes|podes|podrias|quiero que|necesito que|me|te pido que)\s+)+/;

const THING = '(?:esto|esta|este|estos|estas|eso|aqui|aca|lo que (?:tengo|te muestro|estoy mostrando|hay (?:aqui|aca|delante))|por la camara|la camara|con la camara|mi (?:cara|ropa|escritorio|mano|pantalla))';
/** Lo que puede venir después sin que "mira esto" deje de ser un pedido. */
const THEN = '(?: (?:y|que tengo|que te muestro|que hay|de (?:aqui|aca)|aqui|aca|un momento|por favor|por la camara|con la camara)\\b.*)?$';
const LOOK = [
  new RegExp(`^(?:mira|mires|mirar|mirame|ve|ver|veas|fijate(?: en)?|observa|lee|leer|leeme|leas) ${THING}${THEN}`),
  new RegExp(`^(?:dime |decime |sabes )?(?:que|cual) (?:es|son|dice|pone|ves en) (?:esto|esta|este|estos|estas|eso|aqui|aca)(?: (?:que tengo|que te muestro|que ves|que hay (?:aqui|aca)|de (?:aqui|aca)|aqui|aca)\\b.*)?$`),
  /^(?:dime |decime )?que (?:ves|estas viendo|tengo (?:aqui|aca|en la mano|en las manos|puesto|delante))(?: (?:ahora|aqui|aca|por la camara|con la camara|en la camara))*$/,
  /^(?:sacame|sacar|sacarme|saca|saques|tomame|tomar|tomarme|toma|tomes|hazme|haceme|tira|tirame) una foto(?: (?:y|a|ahora|con la camara|de (?:esto|esta|este|eso|mi))\b.*)?$/,
  /^(?:usa|usar|abre|abrir|abri|enciende|encender|prende|prender) la camara(?: (?:y|para)\b.*)?$/,
  /^como (?:me veo|estoy vestid[oa])(?: hoy| ahora)?$/,
];

const GREETING = '(?:el |mi )?(?:saludo(?: (?:por|de|con) (?:la )?(?:cara|camara)| facial)?|reconocimiento (?:facial|(?:de|por) (?:la )?(?:cara|caras)))';
const GREETING_ON = [
  new RegExp(`^(?:activa|activar|actives|activame|enciende|encender|prende|prender|prendas|habilita|habilitar|pon|poner) ${GREETING}(?: ahora)?$`),
  /^(?:saludame|saludes|reconoceme|reconozcas) (?:cuando|cada vez que|al) (?:me (?:veas|ves|reconozcas)|verme|llegue)$/,
];
const GREETING_OFF = [
  new RegExp(`^(?:desactiva|desactivar|desactives|apaga|apagar|apagues|quita|quitar|deshabilita|deten|detener) ${GREETING}(?: ahora)?$`),
  /^(?:apaga|apagar|apagues|cierra|cerrar|desactiva|desactivar) la camara(?: ahora)?$/,
  /^(?:deja|dejes) de (?:saludarme|reconocerme|mirarme)(?: .{0,30})?$/,
  /^no (?:me )?(?:saludes|reconozcas|mires)(?: mas)?(?: cuando me veas)?$/,
];

export function matchCameraIntent(text: string): CameraIntent | undefined {
  const clauses = text
    .split(CLAUSES)
    .map((clause) => normalizePhrase(clause).replace(COURTESY, ''))
    .filter((clause) => clause && clause.length <= 120);
  const any = (patterns: readonly RegExp[]): boolean => clauses.some((clause) => patterns.some((pattern) => pattern.test(clause)));
  // Apagar gana siempre: si la frase dice las dos cosas, la cámara no se usa.
  if (any(GREETING_OFF)) return 'greeting_off';
  if (any(GREETING_ON)) return 'greeting_on';
  return any(LOOK) ? 'look' : undefined;
}
