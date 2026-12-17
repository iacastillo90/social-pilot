import { describe, expect, it } from "vitest";

import { templateLines } from "../src/hoy/NewDraft";

describe("valores de una plantilla de WhatsApp", () => {
  it("toma un valor por línea y descarta las vacías", () => {
    expect(templateLines(" Ana \n\nmartes\n  ")).toEqual(["Ana", "martes"]);
    expect(templateLines("")).toEqual([]);
  });
});
