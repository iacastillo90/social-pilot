/**
 * El firmware compilado para el ESP32-S3, dentro de QEMU, contra el servidor de voz: `corepack pnpm sim:qemu`.
 * Comprueba arranque, NVS, WebSocket, token, un turno completo y que lo guardado sobrevive a un corte de luz.
 * El corte es apagar QEMU y prender otro con la misma flash: con `esp_restart`, QEMU a veces deja un núcleo corriendo.
 * No mide huecos en el audio: la red emulada descarta paquetes. De eso se ocupa `sim:device`.
 * Necesita Docker, curl y tar en Linux x86_64 (la red del contenedor es la de la máquina). `--no-build` usa lo ya compilado.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";

import { Rig, assertSimulationAllowed } from "./rig.js";

const IMAGE = "espressif/idf:v5.3.2";
/** El QEMU 9.0 que trae la imagen no emula la memoria externa del S3; este sí. El hash es el que publica Espressif. */
const QEMU = {
  url: "https://github.com/espressif/qemu/releases/download/esp-develop-9.2.2-20250817/qemu-xtensa-softmmu-esp_develop_9.2.2_20250817-x86_64-linux-gnu.tar.xz",
  sha256: "588bfaccd0f929650655d10a580f020c6ba9c131712d8fa519280081b8d126eb",
};
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PROJECT = "firmware/esp32/qemu";
const VOICE = path.join(ROOT, "packages/voice-server/tests/fixtures/jfk.pcm");
const REPLY = "Te escucho bien desde el simulador.";

/**
 * Lo que corre en el contenedor: la primera vez arma la flash con la NVS ya configurada; después prende QEMU.
 * Un solo hilo para los dos núcleos: con uno por núcleo, este QEMU se cae (código 139) en 1 de cada 5 a 10 arranques.
 */
const RUN = `set -e
if [ ! -f /run/sim/flash.bin ]; then
python "$IDF_PATH/components/nvs_flash/nvs_partition_generator/nvs_partition_gen.py" generate /run/sim/nvs.csv /tmp/nvs.bin 0x6000 >/dev/null
cd /project/${PROJECT}/build
esptool.py --chip esp32s3 merge_bin -o /run/sim/flash.bin --fill-flash-size 4MB @flash_args 0x9000 /tmp/nvs.bin >/dev/null
fi
exec /opt/qemu-sim/bin/qemu-system-xtensa -M esp32s3 -accel tcg,thread=single -m 8M -nographic -serial stdio -monitor none \
  -global driver=ssi_psram,property=is_octal,value=true \
  -drive file=/run/sim/flash.bin,if=mtd,format=raw \
  -global driver=timer.esp32s3.timg,property=wdt_disable,value=true \
  -nic user,model=open_eth`;

function build(): void {
  const { status } = spawnSync("docker", ["run", "--rm", "-v", `${ROOT}:/project`, "-w", `/project/${PROJECT}`, IMAGE, "idf.py", "build"], { stdio: "inherit" });
  if (status !== 0) throw new Error("No se pudo compilar el firmware para QEMU.");
}

/** Baja QEMU una vez y devuelve su carpeta. */
async function installQemu(): Promise<string> {
  const dir = path.join(ROOT, "sim/out/qemu", QEMU.sha256.slice(0, 12));
  if (existsSync(path.join(dir, "qemu/bin/qemu-system-xtensa"))) return path.join(dir, "qemu");
  await fs.mkdir(dir, { recursive: true });
  const archive = path.join(dir, "qemu.tar.xz");
  if (spawnSync("curl", ["-fsSL", "--retry", "3", "-o", archive, QEMU.url], { stdio: "inherit" }).status !== 0) throw new Error("No se pudo bajar QEMU.");
  if (createHash("sha256").update(await fs.readFile(archive)).digest("hex") !== QEMU.sha256) {
    await fs.rm(archive);
    throw new Error("El QEMU descargado no es el esperado (SHA-256 distinto).");
  }
  if (spawnSync("tar", ["-xJf", archive, "-C", dir], { stdio: "inherit" }).status !== 0) throw new Error("No se pudo abrir QEMU.");
  await fs.rm(archive);
  return path.join(dir, "qemu");
}

/** El puerto serie del equipo emulado. */
class Serial {
  readonly lines: string[] = [];
  private partial = "";
  private child: ChildProcess | undefined;

  attach(child: ChildProcess): void {
    this.child = child;
    child.stdout?.setEncoding("utf8").on("data", (text: string) => this.read(text));
    child.stderr?.setEncoding("utf8").on("data", (text: string) => this.read(text));
  }

  type(key: "w" | "h"): void {
    this.child?.stdin?.write(key);
  }

  count(pattern: RegExp): number {
    return this.lines.filter((line) => pattern.test(line)).length;
  }

  /** Audio que sonó, sumando los tramos: si la red se atrasa, la respuesta sale en más de uno. */
  playedMs(): number {
    return this.lines.reduce((ms, line) => ms + Number(/QEMU parlante (\d+) ms, pico \d+$/.exec(line)?.[1] ?? 0), 0);
  }

  private read(text: string): void {
    const all = (this.partial + text).split("\n");
    this.partial = all.pop() ?? "";
    this.lines.push(...all.map((line) => stripVTControlCharacters(line).trimEnd()));
  }
}

async function main(): Promise<void> {
  assertSimulationAllowed();
  const { values } = parseArgs({ options: { "no-build": { type: "boolean", default: false }, log: { type: "string" } } });
  if (!values["no-build"]) build();

  const qemu = await installQemu();
  const recorded = await fs.readFile(VOICE);
  const phrase = recorded.subarray(32_000, 48_000); // Medio segundo en plena frase: tiene que llegar sin un hueco.
  const rig = await Rig.create({
    external: true,
    real: { transcribe: async (pcm) => (pcm.includes(phrase) ? "hola" : "") },
    respond: async (_text, turn, r) => {
      await turn.tools?.callTool("device_set_volume", { level: 40 });
      return r.write(REPLY, turn);
    },
  });
  const { device, token } = await rig.registry.create("QEMU");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sim-qemu-"));
  const server = (rig.url as string).replace("127.0.0.1", "10.0.2.2"); // La máquina, vista desde QEMU.
  const nvs = ["key,type,encoding,value", "sp_cfg,namespace,,", "ssid,data,string,simulado", "pass,data,string,", `server,data,string,${server}`, `token,data,string,${token}`, "ota,data,string,"];
  await fs.writeFile(path.join(dir, "nvs.csv"), `${nvs.join("\n")}\n`, { mode: 0o600 });
  const name = `sim-qemu-${process.pid}`;
  const serial = new Serial();
  let exited = "";
  const powerOn = (): Promise<void> => {
    const child = spawn("docker", ["run", "--rm", "-i", "--name", name, "--network", "host", "-v", `${ROOT}:/project:ro`, "-v", `${dir}:/run/sim`, "-v", `${qemu}:/opt/qemu-sim:ro`, IMAGE, "bash", "-c", RUN], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    exited = "";
    serial.attach(child);
    return new Promise((resolve) => {
      child.on("close", (code) => {
        exited = `código ${code}`;
        resolve();
      });
    });
  };
  const off = powerOn();

  const step = async (what: string, done: () => boolean, maxMs: number): Promise<void> => {
    const from = performance.now();
    await rig.until(what, () => {
      if (exited) throw new Error(`QEMU terminó antes de tiempo (${exited}).`);
      const crash = serial.lines.find((line) => /Guru Meditation|abort\(\) was called|assert failed|Stack smashing/.test(line));
      if (crash) throw new Error(`El firmware se cayó: ${crash}`);
      return done();
    }, maxMs);
    console.log(`✓ ${what} (${((performance.now() - from) / 1000).toFixed(1)} s)`);
  };
  const spokenMs = Math.max(400, REPLY.length * 70);
  try {
    await step("arranca", () => serial.count(/Social Pilot 0\.1\.0-qemu, equipo sp-/) === 1, 90_000);
    await step("lee la configuración de la NVS y se conecta por WebSocket", () => serial.count(/Conectado al servidor de voz/) === 1, 60_000);
    await step("el servidor acepta su token", () => serial.count(/QEMU version aceptada/) === 1, 10_000);
    serial.type("w");
    await step("la palabra de activación abre el micrófono", () => serial.count(/QEMU luces: escuchando/) > 0, 10_000);
    serial.type("h");
    await step("la frase llega entera al servidor", () => rig.transcripts.includes("hola"), 30_000);
    await step("suena la respuesta completa", () => Math.abs(serial.playedMs() - spokenMs) < 10, 60_000);
    await step("cambia el volumen que pidió el asistente", () => serial.lines.some((l) => Math.abs(Number(/parlante \d+ ms, pico (\d+)/.exec(l)?.[1]) - 1600) < 20), 1000);
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    await off;
    void powerOn();
    await step("se le corta la luz, arranca de nuevo y vuelve a entrar", () => serial.count(/QEMU version aceptada/) === 2, 90_000);
    serial.type("w");
    await step("vuelve a escuchar", () => serial.count(/QEMU luces: escuchando/) > 1, 10_000);
    const before = serial.count(/pico 1[56]\d\d$/);
    serial.type("h");
    await step("el volumen guardado sigue después del corte", () => serial.count(/pico 1[56]\d\d$/) > before, 60_000);
    await rig.registry.remove(device.id);
    await step("al borrar el equipo, muestra que el token no sirve", () => serial.count(/QEMU luces: token rechazado/) > 0, 20_000);
    console.log("\nFirmware en QEMU: todo bien. Micrófono, parlante, luces, botones y Wi-Fi son de mentira.");
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}\n\nÚltimas líneas del equipo:\n${serial.lines.slice(-40).join("\n")}`);
    process.exitCode = 1;
  } finally {
    if (values.log) await fs.writeFile(values.log, `${serial.lines.join("\n")}\n`);
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    await rig.close().catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
    await fs.rm(dir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
