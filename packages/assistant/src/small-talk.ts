/** Frases enteras, ya sin acentos ni signos. */
const SMALL_TALK =
  /^(?:(?:hola|holi|hey|hello|buenas|buenos dias|buen dia|buenas tardes|buenas noches|que tal|como estas|como andas|como va|como te va|pilot|gracias|muchas gracias|mil gracias|chao|chau|adios|hasta luego|nos vemos)(?: |$))+$/;

/**
 * Solo saludo, agradecimiento o despedida, sin ningún pedido. Esos turnos van sin la
 * lista de herramientas, que es casi todo el tamaño de un pedido: no la necesitan y con
 * ella un modelo gratuito puede tardar mucho más en decir "hola". Ante la duda, false.
 */
export function isSmallTalk(text: string): boolean {
  const clean = text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return clean.length <= 60 && SMALL_TALK.test(clean);
}
