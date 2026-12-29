/**
 * Un JPEG en base64 estricto y dentro del tope. Se mira el contenido, no lo que
 * diga quien lo manda: es lo único que se acepta como foto.
 */
export function isJpegBase64(data: unknown, maxBytes: number): data is string {
  if (typeof data !== "string" || data.length > Math.ceil(maxBytes / 3) * 4) return false;
  const bytes = Buffer.from(data, "base64");
  return bytes.toString("base64") === data && bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}
