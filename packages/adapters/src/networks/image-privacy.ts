/**
 * Deja una foto JPEG o PNG lista para una red que sirve el archivo tal como llega:
 * sin ubicación, cámara ni comentarios. La imagen no se vuelve a comprimir. De los
 * datos EXIF solo queda la orientación, para que no aparezca girada.
 */
export type CleanImage = { bytes: Uint8Array; width?: number; height?: number };

export function stripImageMetadata(bytes: Uint8Array, contentType: string): CleanImage {
  return contentType === "image/png" ? stripPng(bytes) : stripJpeg(bytes);
}

const unreadable = () => new Error("No se pudo leer la imagen: guárdala de nuevo como JPEG o PNG");

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const ascii = (bytes: Uint8Array, from: number, length: number) => String.fromCharCode(...bytes.subarray(from, from + length));

/** Orientación (1 a 8) de un segmento APP1 con EXIF; undefined si no la trae. */
function exifOrientation(segment: Uint8Array): number | undefined {
  if (ascii(segment, 0, 4) !== "Exif" || segment.length < 14) return undefined;
  const tiff = new DataView(segment.buffer, segment.byteOffset + 6, segment.length - 6);
  const little = tiff.getUint16(0) === 0x4949;
  const ifd = tiff.getUint32(4, little);
  if (ifd + 2 > tiff.byteLength) return undefined;
  const count = tiff.getUint16(ifd, little);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.byteLength) return undefined;
    if (tiff.getUint16(entry, little) !== 0x0112) continue;
    const value = tiff.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : undefined;
  }
  return undefined;
}

/** Segmento APP1 mínimo, con la orientación como único dato. */
function orientationSegment(orientation: number): Uint8Array {
  return Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22, // marcador y largo (34)
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // TIFF big endian, primer IFD en 8
    0x00, 0x01, // una entrada
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, // no hay más IFD
  ]);
}

function stripJpeg(bytes: Uint8Array): CleanImage {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw unreadable();
  const kept: Uint8Array[] = [];
  let orientation: number | undefined;
  let size: { width: number; height: number } | undefined;
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) throw unreadable();
    while (bytes[at + 1] === 0xff) at += 1; // relleno
    const marker = bytes[at + 1];
    if (marker === undefined) throw unreadable();
    // Fin de la imagen: lo que venga después (otra foto, un video) no se publica.
    if (marker === 0xd9) break;
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    let end = at + 2 + length;
    if (length < 2 || end > bytes.length) throw unreadable();
    const body = bytes.subarray(at + 4, end);
    if (marker === 0xda) {
      // Datos comprimidos: siguen hasta el próximo marcador que no sea relleno (00) ni reinicio (D0 a D7).
      while (end < bytes.length) {
        const next = bytes[end + 1] ?? 0xd9;
        if (bytes[end] === 0xff && next !== 0x00 && !(next >= 0xd0 && next <= 0xd7)) break;
        end += 1;
      }
    }
    // SOF0 a SOF15, sin DHT (C4), JPG (C8) ni DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && body.length >= 5) {
      size = { height: (body[1]! << 8) | body[2]!, width: (body[3]! << 8) | body[4]! };
    }
    if (marker === 0xe1) orientation ??= exifOrientation(body);
    // De los APPn quedan JFIF (E0), el perfil de color (E2) y Adobe (EE), que cambian cómo se ve.
    const metadata = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
    const visual = marker === 0xe0 || marker === 0xee || (marker === 0xe2 && ascii(body, 0, 11) === "ICC_PROFILE");
    if (!metadata || visual) kept.push(bytes.subarray(at, end));
    at = end;
  }
  // JFIF, si está, tiene que seguir primero.
  const jfif = kept[0]?.[1] === 0xe0 ? 1 : 0;
  if (orientation && orientation > 1) kept.splice(jfif, 0, orientationSegment(orientation));
  const sideways = orientation !== undefined && orientation >= 5;
  return {
    bytes: join([Uint8Array.from([0xff, 0xd8]), ...kept, Uint8Array.from([0xff, 0xd9])]),
    ...(size?.width && size.height ? (sideways ? { width: size.height, height: size.width } : size) : {}),
  };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_METADATA = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function stripPng(bytes: Uint8Array): CleanImage {
  if (PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) throw unreadable();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let size: { width: number; height: number } | undefined;
  let at = 8;
  while (at + 12 <= bytes.length) {
    const end = at + 12 + view.getUint32(at);
    if (end > bytes.length) throw unreadable();
    const type = ascii(bytes, at + 4, 4);
    if (type === "IHDR" && end - at >= 20) size = { width: view.getUint32(at + 8), height: view.getUint32(at + 12) };
    if (!PNG_METADATA.has(type)) kept.push(bytes.subarray(at, end));
    at = end;
    if (type === "IEND") break;
  }
  return { bytes: join(kept), ...(size?.width && size.height ? size : {}) };
}
