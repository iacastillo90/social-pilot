/**
 * whisper-server falso para las pruebas: mismos argumentos, rutas y respuestas que el real,
 * y también atiende de a una inferencia. Lee su comportamiento de `behavior.json` y anota lo
 * que pasa en `events.log`, los dos en la carpeta que recibe como primer argumento.
 *
 * behavior.json: { loadMs, inferMs, exitOnStart, crashOnInference, hang, status, body, noise }
 */
/* global process, Buffer, setTimeout, clearTimeout */
import { appendFileSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";

const [dir, ...args] = process.argv.slice(2);
const arg = (name) => args[args.indexOf(name) + 1];
const behavior = () => JSON.parse(readFileSync(path.join(dir, "behavior.json"), "utf8"));
const log = (event) => appendFileSync(path.join(dir, "events.log"), `${JSON.stringify(event)}\n`);

log({ event: "start", pid: process.pid, host: arg("--host"), args });
const { loadMs = 0, exitOnStart = false } = behavior();
if (exitOnStart) {
  process.stderr.write("error: failed to initialize whisper context\n");
  process.exit(3);
}

let turn = Promise.resolve();
const server = http.createServer((request, response) => {
  const prefix = arg("--request-path");
  if (request.url === `${prefix}/health`) return response.end('{"status":"ok"}');
  if (request.url !== `${prefix}/inference`) return response.writeHead(404).end();
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    turn = turn.then(() => infer(Buffer.concat(chunks), response));
  });
});

function infer(body, response) {
  const { inferMs = 0, crashOnInference = false, hang = false, status = 200, noise = 0, body: reply } = behavior();
  const text = body.toString("latin1");
  log({
    event: "inference",
    pid: process.pid,
    language: /name="language"\r\n\r\n(.*)\r\n/.exec(text)?.[1],
    wavBytes: text.includes("RIFF") ? text.lastIndexOf("\r\n--") - text.indexOf("RIFF") : 0,
  });
  if (noise) process.stderr.write("x".repeat(noise));
  if (crashOnInference) process.exit(139);
  return new Promise((resolve) => {
    const timer = hang
      ? undefined
      : setTimeout(() => {
          log({ event: "done" });
          response.writeHead(status).end(reply ?? '{"text":" hola\\n mundo\\n"}');
          resolve();
        }, inferMs);
    // El real corta la inferencia cuando el cliente cierra la conexión.
    response.on("close", () => {
      if (response.writableFinished) return;
      clearTimeout(timer);
      log({ event: "aborted" });
      resolve();
    });
  });
}

// Como el real: el puerto se abre recién cuando el modelo está cargado.
setTimeout(() => server.listen(Number(arg("--port")), arg("--host")), loadMs);
