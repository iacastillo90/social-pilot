import fs from "node:fs/promises";
import path from "node:path";

import type { SimDevice } from "./rig.js";
import type { ScenarioResult } from "./scenarios.js";

/** La pantalla de 128x64 como texto: dos filas de puntos por renglón. */
export function screenText(screen: Buffer): string {
  const lit = (x: number, y: number): boolean => (((screen[(y >> 3) * 128 + x] ?? 0) >> (y & 7)) & 1) === 1;
  const lines: string[] = [];
  for (let y = 0; y < 64; y += 2) {
    let line = "";
    for (let x = 0; x < 128; x++) line += lit(x, y) ? (lit(x, y + 1) ? "█" : "▀") : lit(x, y + 1) ? "▄" : " ";
    lines.push(line.trimEnd());
  }
  return lines.join("\n");
}

const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ");

export function markdown(results: ScenarioResult[], real = false): string {
  const failed = results.filter((r) => !r.ok);
  const lines = [
    "# Equipo simulado",
    "",
    `**${results.length - failed.length} de ${results.length} escenarios bien.**`,
    "",
    real
      ? "Con Whisper y Piper reales y el reloj de la máquina: los tiempos dependen de esta computadora."
      : "Reloj simulado: STT, modelo y TTS son falsos y sus demoras son fijas (300 ms, 200 ms y 150 ms). Los tiempos sirven para comparar cambios, no como lo que se va a sentir en uso.",
    "Es real la lógica del firmware (el mismo código C), el servidor de voz, la cola de aprobación y los recordatorios.",
    "No demuestra cancelación de eco, palabra de activación, micrófono, parlante, Wi-Fi ni consumo: ver docs/PRUEBA_HARDWARE.md.",
    "",
    "| Escenario | Resultado | Comprobaciones |",
    "|---|---|---|",
    ...results.map((r) => `| ${r.title} | ${r.ok ? "bien" : "**falla**"} | ${r.checks.filter((c) => c.ok).length} de ${r.checks.length} |`),
    "",
  ];
  if (failed.length > 0) {
    lines.push("## Fallas", "");
    for (const r of failed) for (const c of r.checks) if (!c.ok) lines.push(`- **${r.title}:** ${c.name}${c.detail ? ` (${cell(c.detail)})` : ""}`);
    lines.push("");
  }
  lines.push("## Métricas", "", "| Escenario | Métrica | Valor |", "|---|---|---|");
  for (const r of results) for (const [name, value] of Object.entries(r.metrics)) lines.push(`| ${r.title} | ${name} | ${value} |`);
  return `${lines.join("\n")}\n`;
}

async function writeDevice(dir: string, device: SimDevice, untilMs: number): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const timeline = [...device.timeline].sort((a, b) => a.ms - b.ms);
  await fs.writeFile(path.join(dir, "linea-de-tiempo.json"), `${JSON.stringify(timeline, null, 1)}\n`);
  await fs.writeFile(path.join(dir, "parlante.wav"), device.speaker.wav(untilMs));
  await fs.writeFile(path.join(dir, "microfono.wav"), device.mic.wav(untilMs));
  const seen = new Set<string>();
  const screens = device.screens.filter((s) => !seen.has(s.mode) && seen.add(s.mode));
  await fs.writeFile(path.join(dir, "pantalla.txt"), screens.map((s) => `${s.mode} (${s.ms} ms)\n${screenText(s.screen)}\n`).join("\n"));
}

/** Escribe el informe y, por escenario y equipo, lo que sonó, lo que se oyó y la línea de tiempo. */
export async function writeReport(out: string, results: ScenarioResult[], real = false): Promise<string> {
  await fs.mkdir(out, { recursive: true });
  for (const result of results) {
    for (const device of result.devices) await writeDevice(path.join(out, result.id, device.name.toLowerCase()), device, result.simulatedMs);
  }
  const plain = results.map(({ devices: _devices, ...rest }) => rest);
  await fs.writeFile(path.join(out, "informe.json"), `${JSON.stringify(plain, null, 2)}\n`);
  const file = path.join(out, "informe.md");
  await fs.writeFile(file, markdown(results, real));
  return file;
}
