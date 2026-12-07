export class CvExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CvExtractionError";
  }
}

export type CvExtractors = {
  docx: (buffer: Buffer) => Promise<string>;
  pdf: (buffer: Buffer) => Promise<string>;
};

type MammothModule = {
  default?: { extractRawText: (input: { buffer: Buffer }) => Promise<{ value: string }> };
  extractRawText?: (input: { buffer: Buffer }) => Promise<{ value: string }>;
};

export function defaultCvExtractors(): CvExtractors {
  return {
    async docx(buffer: Buffer): Promise<string> {
      const imported = (await import("mammoth")) as unknown as MammothModule;
      const extractRawText = imported.default?.extractRawText ?? imported.extractRawText;
      if (!extractRawText) throw new CvExtractionError("Could not load mammoth for DOCX extraction");
      const result = await extractRawText({ buffer });
      return result.value;
    },
    async pdf(buffer: Buffer): Promise<string> {
      const { getDocumentProxy, extractText } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const { text } = await extractText(pdf, { mergePages: true });
      return text;
    },
  };
}

const CONTROL_CHARS = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i))
  .filter((_, i) => i !== 9 && i !== 10 && i !== 13)
  .join("") + String.fromCharCode(127);
const CONTROL_RE = new RegExp(`[${CONTROL_CHARS}]`, "g");

function normalizeCvText(raw: string): string {
  const clean = raw.replace(CONTROL_RE, "").replace(/\r/g, "\n");
  return clean.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Lee un CV en PDF, DOCX, texto plano o Markdown y devuelve texto limpio.
 * Si el archivo está protegido o no contiene texto editable (por ejemplo, escaneado),
 * lanza un error para informar al cliente.
 */
export async function extractCvText(
  buffer: Buffer,
  contentType: string,
  extractors: CvExtractors = defaultCvExtractors(),
): Promise<string> {
  const cleanType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  let raw = "";

  try {
    if (cleanType === "application/pdf") {
      raw = await extractors.pdf(buffer);
    } else if (cleanType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      raw = await extractors.docx(buffer);
    } else if (cleanType === "text/plain" || cleanType === "text/markdown") {
      raw = buffer.toString("utf-8");
    } else {
      throw new CvExtractionError(`Formato no soportado para extracción de CV: ${cleanType || "desconocido"}`);
    }
  } catch (error) {
    if (error instanceof CvExtractionError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new CvExtractionError(`No pudimos leer el archivo (${message}). Si es un PDF escaneado o protegido, usa la versión en texto.`);
  }

  const text = normalizeCvText(raw);
  if (text.length === 0) {
    throw new CvExtractionError("El archivo no tiene texto editable. Si es una imagen o PDF escaneado, usa un archivo con texto.");
  }

  return text.slice(0, 200_000);
}
