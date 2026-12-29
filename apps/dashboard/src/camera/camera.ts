/* Cámara del navegador. Solo se abre desde un clic o con el saludo encendido por la persona. */

/** Lado mayor de la foto que se manda al modelo: alcanza para leer un cartel y pesa poco. */
export const PHOTO_MAX_SIDE = 1280;
/** Lo mismo, para la foto pedida hablando: viaja en un solo mensaje de la voz, con tope de 160 KB. */
export const VOICE_PHOTO_MAX_SIDE = 1024;
export const VOICE_PHOTO_MAX_BYTES = 160 * 1024;
/** Lo que tarda una cámara en ajustar la luz al abrirse: antes, la foto sale oscura. */
const WARM_UP_MS = 700;
/** Tope propio, por debajo del de la API (1 MB). */
export const PHOTO_MAX_BYTES = 900 * 1024;

export type Photo = {
  /** JPEG en base64, sin el prefijo `data:`. */
  data: string;
  /** `data:` URL para mostrarla mientras se escribe la pregunta. */
  url: string;
};

/** Qué decirle a la persona cuando la cámara no abre. */
export function cameraError(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError") return "No hay permiso para usar la cámara. Actívalo en el candado de la barra de direcciones.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No se encontró ninguna cámara.";
  if (name === "NotReadableError") return "Otra aplicación está usando la cámara. Ciérrala y prueba de nuevo.";
  return error instanceof Error && error.message ? error.message : "No se pudo abrir la cámara.";
}

export async function openCamera(size: { width: number; height: number }): Promise<MediaStream> {
  // Los navegadores solo dan la cámara en localhost o con HTTPS.
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Este navegador no permite usar la cámara aquí: abre el panel en localhost o con HTTPS.");
  }
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { width: { ideal: size.width }, height: { ideal: size.height }, facingMode: "user" },
  });
}

export function closeCamera(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((track) => track.stop());
}

/** Muestra la cámara en un <video> y espera a que haya imagen. */
export async function attachCamera(video: HTMLVideoElement, stream: MediaStream): Promise<void> {
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
}

/** Medidas de la foto: se achica si pasa del tope, nunca se agranda. */
export function fitWithin(width: number, height: number, max: number = PHOTO_MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function base64Bytes(data: string): number {
  return Math.floor((data.length * 3) / 4);
}

export function takePhoto(video: HTMLVideoElement, maxSide: number = PHOTO_MAX_SIDE, maxBytes: number = PHOTO_MAX_BYTES): Photo {
  if (!video.videoWidth || !video.videoHeight) throw new Error("La cámara todavía no tiene imagen. Prueba de nuevo.");
  const canvas = document.createElement("canvas");
  Object.assign(canvas, fitWithin(video.videoWidth, video.videoHeight, maxSide));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Este navegador no pudo sacar la foto.");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.85, 0.7, 0.5, 0.3]) {
    const url = canvas.toDataURL("image/jpeg", quality);
    const data = url.slice(url.indexOf(",") + 1);
    if (base64Bytes(data) <= maxBytes) return { data, url };
  }
  throw new Error("La foto pesa demasiado. Prueba de nuevo.");
}

/** Abre la cámara, saca una foto y la apaga. Nunca con la pestaña oculta. */
export async function snapPhoto(): Promise<Photo> {
  if (document.hidden) throw new Error("El panel tiene que estar a la vista para usar la cámara.");
  let stream: MediaStream | null = null;
  try {
    stream = await openCamera({ width: 1280, height: 720 });
    const video = document.createElement("video");
    await attachCamera(video, stream);
    await new Promise((resolve) => window.setTimeout(resolve, WARM_UP_MS));
    return takePhoto(video, VOICE_PHOTO_MAX_SIDE, VOICE_PHOTO_MAX_BYTES);
  } catch (error) {
    throw new Error(cameraError(error));
  } finally {
    closeCamera(stream);
  }
}
