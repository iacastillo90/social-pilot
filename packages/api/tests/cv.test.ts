import { describe, expect, it } from "vitest";

import { CvExtractionError, extractCvText } from "@social-pilot/api";

/** PDF mínimo de una página con una línea de texto, armado a mano (sin herramientas externas). */
function tinyPdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(body));
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

describe("extractCvText con los lectores reales", () => {
  it("lee el texto de un PDF con unpdf", async () => {
    const text = await extractCvText(tinyPdf("Ivan - Arquitecto de software"), "application/pdf");
    expect(text).toContain("Arquitecto de software");
  });

  it("un PDF roto da un error que explica qué hacer", async () => {
    const error = await extractCvText(Buffer.from("%PDF-1.4 esto no es un pdf"), "application/pdf").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CvExtractionError);
    expect((error as Error).message).toContain("versión en texto");
  });
});
