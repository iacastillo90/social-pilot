/**
 * `corepack pnpm sim:qemu`: arranca el firmware real (variante `sdkconfig.qemu`) en el
 * QEMU de Espressif contra el servidor de voz real con transcripción, modelo y voz
 * falsos, y comprueba arranque, NVS, red, WebSocket, autenticación y un turno.
 *
 * QEMU no emula Wi-Fi, I2S, I2C ni RMT: la red es la Ethernet "open_eth" y el
 * micrófono manda un tono fijo (`main/audio_qemu.c`). Necesita Docker con la imagen
 * espressif/idf:v5.3.2 y el firmware ya compilado:
 *
 *   idf.py -B build-qemu -DSDKCONFIG=build-qemu/sdkconfig \
 *     -DSDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.qemu" build
 *
 * Opciones: `--build <carpeta>` (por defecto firmware/esp32/build-qemu) y `--out <carpeta>`.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Harness } from "../device/harness.js";

const PORT = 18990; // CONFIG_SP_QEMU_SERVER: ws://10.0.2.2:18990, el host visto desde QEMU
const TIMEOUT_MS = 120_000;

type Check = { name: string; ok: boolean };

const MARKS: Array<{ name: string; pattern: RegExp }> = [
  { name: "arranca la aplicación", pattern: /Calling app_main\(\)/ },
  { name: "lee la NVS y sigue (variante QEMU)", pattern: /Variante QEMU/ },
  { name: "obtiene IP por la Ethernet de QEMU", pattern: /net: IP \d+\.\d+\.\d+\.\d+/ },
  { name: "se autentica con el servidor de voz", pattern: /Listo\. Dec/ },
  { name: "abre una conversación", pattern: /Escuchando/ },
  { name: "el servidor transcribe la frase", pattern: /Oí: hola desde qemu/ },
  { name: "recibe el audio de la respuesta", pattern: /QEMU: \d+ bytes de audio recibidos/ },
];

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const arg = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? path.resolve(args[i + 1]!) : fallback;
  };
  const build = arg("--build", path.resolve("firmware/esp32/build-qemu"));
  const outDir = arg("--out", path.resolve("sim/out/qemu"));
  mkdirSync(outDir, { recursive: true });

  const harness = new Harness(PORT);
  harness.addDevice("token-qemu", "qemu-01");
  harness.heard.push("hola desde qemu");
  harness.brain = () => ({ text: "Hola, te escucho desde el servidor [2s]" });
  await harness.start();

  const script = [
    ". /opt/esp/idf/export.sh >/dev/null 2>&1",
    "esptool.py --chip esp32s3 merge_bin --fill-flash-size 16MB -o /tmp/flash.bin @flash_args >/dev/null",
    "exec qemu-system-xtensa -nographic -machine esp32s3 -drive file=/tmp/flash.bin,if=mtd,format=raw -nic user,model=open_eth",
  ].join(" && ");
  const name = `sp-qemu-${process.pid}`;
  const qemu = spawn("docker", ["run", "--rm", "--name", name, "--network", "host", "-v", `${build}:/fw:ro`, "-w", "/fw", "espressif/idf:v5.3.2", "bash", "-c", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  const seen = new Set<string>();
  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, TIMEOUT_MS);
    const onData = (chunk: Buffer) => {
      // eslint-disable-next-line no-control-regex
      log += chunk.toString().replace(/\u001b\[[0-9;]*m/g, "");
      for (const m of MARKS) if (!seen.has(m.name) && m.pattern.test(log)) seen.add(m.name);
      if (seen.size === MARKS.length) {
        clearTimeout(timer);
        setTimeout(resolve, 1000);
      }
    };
    qemu.stdout.on("data", onData);
    qemu.stderr.on("data", onData);
    qemu.on("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await done;
  await new Promise<void>((resolve) => {
    const stop = spawn("docker", ["rm", "-f", name], { stdio: "ignore" });
    stop.on("exit", () => resolve());
    stop.on("error", () => resolve());
  });
  await harness.stop();

  const checks: Check[] = MARKS.map((m) => ({ name: m.name, ok: seen.has(m.name) }));
  checks.push({ name: "el servidor recibió una sola frase", ok: harness.transcriptions === 1 });
  writeFileSync(path.join(outDir, "serial.log"), log);
  writeFileSync(path.join(outDir, "report.json"), `${JSON.stringify({ simulated: true, emulator: "qemu-system-xtensa esp32s3", checks }, null, 2)}\n`);
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}`);
  console.log(`\nRegistro serie: ${path.relative(process.cwd(), path.join(outDir, "serial.log"))}`);
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
