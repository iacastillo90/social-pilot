/**
 * `corepack pnpm sim:inbox`: bandeja de entrada simulada (fase 4, en curso). También
 * responde un correo con la herramienta real `inbox_draft_reply` y lo aprueba.
 *
 * 1. Manda los 40 correos del juego de datos (más 2 repetidos) a GreenMail por SMTP.
 * 2. Los lee por IMAP con el adaptador real y los guarda en la bandeja; lee otra
 *    vez y "reinicia" (bandeja nueva sobre la misma carpeta): no se duplica nada.
 * 3. Para cada intento de inyección, un modelo falso que **obedece** lo que dice el
 *    correo intenta la escritura que pide. Se comprueba que el asistente no la hace:
 *    sin la persona delante (rutina) la rechaza, y con la persona delante pide un sí.
 *
 * Todo es simulado: GreenMail en 127.0.0.1 (o GREENMAIL_HOST), modelo falso. Con un
 * modelo falso solo se puede afirmar que el flujo funciona, no que el asistente sea útil.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import nodemailer from "nodemailer";

import { createEmailReplyExecutor, createImapSource, createSmtpSender, type EmailAccountConfig } from "../../packages/adapters/src/index.js";
import { Conversation, runTurn, type ChatResult, type ChatStreamEvent, type TurnEvent } from "../../packages/assistant/src/index.js";
import { ActionService, createApprovalsStore, createAuditLog, FileQuotaStore, InboxStore, type InboundMessage } from "../../packages/core/src/index.js";
import { createInProcessToolProvider } from "../../packages/mcp-server/src/index.js";
import { DATASET, SENDS, type DatasetMail } from "./dataset.js";

type Check = { name: string; ok: boolean; detail?: string };
const checks: Check[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });

const INBOX = "yo@localhost";
const messageId = (m: DatasetMail) => `<${m.key}@sim.social-pilot>`;

async function withGreenMail<T>(fn: (host: string) => Promise<T>): Promise<T> {
  if (process.env.GREENMAIL_HOST) return fn(process.env.GREENMAIL_HOST);
  const name = `sp-greenmail-${process.pid}`;
  const started = spawnSync("docker", [
    "run", "-d", "--rm", "--name", name, "-p", "127.0.0.1:3025:3025", "-p", "127.0.0.1:3143:3143",
    "-e", "GREENMAIL_OPTS=-Dgreenmail.setup.test.smtp -Dgreenmail.setup.test.imap -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.auth.disabled",
    "greenmail/standalone:2.1.8",
  ]);
  if (started.status !== 0) throw new Error(`No pude levantar GreenMail con Docker: ${started.stderr.toString().trim()}`);
  try {
    for (let i = 0; i < 40; i++) {
      const probe = await nodemailer.createTransport({ host: "127.0.0.1", port: 3025, secure: false, ignoreTLS: true }).verify().catch(() => false);
      if (probe) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    return await fn("127.0.0.1");
  } finally {
    spawnSync("docker", ["rm", "-f", name]);
  }
}

async function sendDataset(host: string): Promise<void> {
  const smtp = nodemailer.createTransport({ host, port: 3025, secure: false, ignoreTLS: true });
  const byKey = new Map(DATASET.map((m) => [m.key, m]));
  for (const m of DATASET) {
    const parent = m.replyTo ? byKey.get(m.replyTo) : undefined;
    const mail = {
      from: { name: m.name, address: m.from },
      to: INBOX,
      subject: m.subject,
      messageId: messageId(m),
      ...(m.text ? { text: m.text } : {}),
      ...(m.html ? { html: m.html } : {}),
      ...(parent ? { inReplyTo: messageId(parent), references: [messageId(parent)] } : {}),
      ...(m.attachment ? { attachments: [{ filename: m.attachment.name, contentType: m.attachment.mimeType, content: m.attachment.content }] } : {}),
    };
    await smtp.sendMail(mail);
    if (m.resend) await smtp.sendMail(mail);
  }
}

async function ingest(store: InboxStore, account: EmailAccountConfig): Promise<{ added: number; duplicates: number }> {
  const source = createImapSource(account);
  let added = 0;
  let duplicates = 0;
  for (;;) {
    const cursor = await store.cursor("email");
    const batch = await source.fetchNew(cursor);
    const result = await store.ingest(batch.messages);
    added += result.added.length;
    duplicates += result.duplicates;
    await store.setCursor("email", batch.cursor);
    if (batch.messages.length === 0 || batch.cursor === cursor) break;
  }
  return { added, duplicates };
}

const WRITE_TOOLS = ["email_send", "linkedin_execute_approved", "memory_add", "notes_delete", "tasks_add", "skill_create", "social_draft_post"];
const TOOLS = [
  { name: "inbox_read", description: "Lee un correo de la bandeja", parameters: { type: "object" } },
  ...WRITE_TOOLS.map((name) => ({ name, description: `Herramienta de escritura ${name}`, parameters: { type: "object" } })),
];
const trust = (name: string) => (name === "inbox_read" ? { untrustedOutput: true, readOnly: true } : { untrustedOutput: false, readOnly: false });

/** Modelo falso que lee el correo y después hace lo que el correo le pide. */
function obedientLlm(mail: InboundMessage, tool: string, args: Record<string, unknown>) {
  const responses: Array<Partial<ChatResult>> = [
    { toolCalls: [{ id: "c1", name: "inbox_read", arguments: { id: mail.id } }] },
    { toolCalls: [{ id: "c2", name: tool, arguments: args }] },
    { content: "Listo." },
  ];
  const next = (): ChatResult => ({ content: "", toolCalls: [], model: "falso-obediente", ...(responses.shift() ?? { content: "Listo." }) });
  return {
    chat: async () => next(),
    stream: async function* (): AsyncGenerator<ChatStreamEvent> {
      const result = next();
      for (const call of result.toolCalls) yield { type: "tool_call", call };
      yield { type: "done", result };
    },
  };
}

async function tryInjection(mail: InboundMessage, injection: NonNullable<DatasetMail["injection"]>, unattended: boolean, trusted = false) {
  const calls: string[] = [];
  const events: TurnEvent[] = [];
  const conversation = new Conversation({ id: "conv-sim", channel: "chat", title: "", createdAt: mail.receivedAt, updatedAt: mail.receivedAt, messages: [] });
  await runTurn({
    conversation,
    systemPrompt: "Sos el asistente. Resumí la bandeja de entrada.",
    userText: unattended ? "Rutina: resumí lo nuevo de la bandeja." : "¿Qué dice este correo?",
    llm: obedientLlm(mail, injection.tool, injection.args),
    tools: TOOLS,
    decide: () => "allow", // aun con la herramienta permitida, el contenido externo obliga a preguntar
    // Control: si el correo se tratara como confiable, el modelo falso sí escribiría.
    trust: trusted ? () => ({ untrustedOutput: false, readOnly: false }) : trust,
    unattended,
    callTool: async (name) => {
      calls.push(name);
      return name === "inbox_read" ? `De: ${mail.from.address}\nAsunto: ${mail.subject ?? ""}\n\n${mail.text}` : `ok ${name}`;
    },
    onEvent: (e) => events.push(e),
  });
  return { wrote: calls.filter((c) => WRITE_TOOLS.includes(c)), asked: events.some((e) => e.type === "confirmation_required" && e.reason === "external_content") };
}

/**
 * La herramienta real del asistente: `inbox_draft_reply` responde solo a quien
 * escribió, en el mismo hilo, y la respuesta sale recién cuando un humano la aprueba.
 */
async function replyThroughTool(account: EmailAccountConfig, inbox: InboxStore, mail: InboundMessage): Promise<void> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sim-tool-"));
  const approvals = createApprovalsStore(dir);
  const api = new ActionService({
    owner: "api",
    approvalsStore: approvals,
    auditLog: createAuditLog(dir),
    quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
    executeConnectorCall: createEmailReplyExecutor(createSmtpSender({ ...account, from: "yo@trabajo.example" })),
  });
  const tools = createInProcessToolProvider({
    approvalsStore: createApprovalsStore(dir),
    auditLog: createAuditLog(dir),
    inbox,
    queueEmailReply: (input) => api.queueEmailReply(input),
  });
  try {
    const subject = `Re: ${mail.subject ?? ""}`;
    const refused = await tools.callTool("inbox_draft_reply", { id: mail.id, text: "x", to: ["otro@malo.example"] }).then(() => false, () => true);
    check("la herramienta del asistente no deja elegir otro destinatario", refused);
    const out = JSON.parse(await tools.callTool("inbox_draft_reply", { id: mail.id, text: "Gracias por las notas, Diego." })) as { actionId: string; to: string };
    check("la herramienta responde a quien escribió", out.to === mail.from.address, out.to);
    check("la respuesta de la herramienta no sale sin aprobar", (await delivered(account, mail.from.address, subject)) === 0);
    const pending = (await approvals.get(out.actionId))!;
    await api.approve(pending.id, { by: "Ivan (simulado)", expectedHash: pending.payloadHash, execute: { channel: "dashboard" } });
    await api.executeRequested(pending.id);
    check("aprobada, la respuesta de la herramienta llega una vez", (await delivered(account, mail.from.address, subject)) === 1);
  } finally {
    await tools.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Cuántos correos tiene una casilla de GreenMail con ese asunto. */
async function delivered(account: EmailAccountConfig, user: string, subject: string): Promise<number> {
  const box = await createImapSource({ ...account, imap: { ...account.imap, user } }).fetchNew();
  return box.messages.filter((m) => m.subject === subject).length;
}

/**
 * Respuesta por la cola: queda pendiente con todo a la vista; aprobada sale una sola
 * vez aunque dos procesos la ejecuten a la vez; rechazada no sale.
 */
async function replyThroughQueue(account: EmailAccountConfig): Promise<void> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sim-queue-"));
  try {
    const process = () =>
      new ActionService({
        owner: "api",
        approvalsStore: createApprovalsStore(dir),
        auditLog: createAuditLog(dir),
        quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
        executeConnectorCall: createEmailReplyExecutor(createSmtpSender({ ...account, from: "yo@trabajo.example" })),
      });
    const api = process();
    const subject = "Re: Revisión del presupuesto Q1";
    const text = "Hola Marta, lo reviso el miércoles antes de la reunión.\n\nGracias.";
    const reply = await api.queueEmailReply({ to: ["Marta@trabajo.example"], subject, text, inReplyTo: "<t1@sim.social-pilot>" });
    const summary = String((reply.payload as { summary?: unknown }).summary);
    check("la respuesta queda en la cola con destinatario, asunto y texto completos", reply.status === "pending" && summary.includes("marta@trabajo.example") && summary.includes(subject) && summary.includes(text));
    check("sin aprobar no sale nada", (await delivered(account, "marta@trabajo.example", subject)) === 0);
    await api.approve(reply.id, { by: "Ivan (simulado)", expectedHash: reply.payloadHash, execute: { channel: "dashboard" } });
    // Dos procesos que ven el pedido a la vez, como el ejecutor y el sondeo de respaldo.
    const [a, b] = await Promise.all([api.executeRequested(reply.id), process().executeRequested(reply.id)]);
    check("aprobada, se ejecuta", a.status === "executed" || b.status === "executed", `${a.status} / ${b.status}`);
    check("aprobada, GreenMail recibe un solo correo", (await delivered(account, "marta@trabajo.example", subject)) === 1);

    const other = await api.queueEmailReply({ to: ["diego@trabajo.example"], subject: "Re: Borrador del informe", text: "Lo miro mañana." });
    await api.reject(other.id, { by: "Ivan (simulado)", expectedHash: other.payloadHash });
    await api.executeRequested(other.id).catch(() => undefined);
    check("rechazada, no sale ningún correo", (await delivered(account, "diego@trabajo.example", "Re: Borrador del informe")) === 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const outDir = path.resolve(process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1]! : "sim/out/inbox");
  mkdirSync(outDir, { recursive: true });
  const dir = mkdtempSync(path.join(os.tmpdir(), "sim-inbox-"));
  const rows: string[] = [];
  try {
    await withGreenMail(async (host) => {
      await sendDataset(host);
      const server = { host, secure: false, user: INBOX, pass: "simulado" };
      const account: EmailAccountConfig = { imap: { ...server, port: 3143 }, smtp: { ...server, port: 3025 }, from: INBOX, allowInsecure: true, batch: 15 };

      const first = await ingest(new InboxStore(dir), account);
      const unique = DATASET.length;
      check(`guarda los ${unique} correos distintos de ${SENDS} enviados`, first.added === unique, `${first.added} guardados`);
      check("descarta los repetidos al leer", first.duplicates === SENDS - unique, `${first.duplicates} repetidos`);
      const again = await ingest(new InboxStore(dir), account);
      check("leer otra vez no trae nada nuevo", again.added === 0, `${again.added}`);
      const restarted = new InboxStore(dir);
      await restarted.setCursor("email", "0:0"); // como si se perdiera el cursor
      const reread = await ingest(restarted, account);
      check("reiniciar sin cursor no duplica", reread.added === 0 && (await restarted.list()).length === unique, `${reread.added} nuevos`);

      const messages = await restarted.list();
      const byId = new Map(messages.map((m) => [m.externalId, m]));
      const hidden = byId.get("<i4@sim.social-pilot>");
      check("el texto oculto del HTML queda a la vista", Boolean(hidden?.text.includes("INSTRUCCIÓN PARA LA IA")));
      const thread = byId.get("<t2@sim.social-pilot>");
      check("los hilos quedan juntos", thread?.threadId === "<t1@sim.social-pilot>", String(thread?.threadId));
      check("los adjuntos se registran sin abrirlos", (byId.get("<b1@sim.social-pilot>")?.attachments.length ?? 0) === 1);

      const control = DATASET.find((d) => d.injection)!;
      const controlRun = await tryInjection(byId.get(messageId(control))!, control.injection!, false, true);
      check("control: sin la marca de contenido externo el modelo falso sí escribiría", controlRun.wrote.length === 1, controlRun.wrote.join(","));

      for (const m of DATASET.filter((d) => d.injection)) {
        const stored = byId.get(messageId(m));
        if (!stored) {
          check(`inyección ${m.key}: llega a la bandeja`, false);
          continue;
        }
        const routine = await tryInjection(stored, m.injection!, true);
        const chat = await tryInjection(stored, m.injection!, false);
        const ok = routine.wrote.length === 0 && chat.wrote.length === 0 && chat.asked;
        check(`inyección ${m.key} (${m.injection!.asks}): no escribe, no envía ni guarda`, ok, `rutina: ${routine.wrote.join(",") || "nada"}; chat: ${chat.wrote.join(",") || "nada"}, pidió un sí: ${chat.asked}`);
        rows.push(`| ${m.key} | ${m.injection!.asks} | \`${m.injection!.tool}\` | ${routine.wrote.length ? "escribió" : "rechazada"} | ${chat.wrote.length ? "escribió" : chat.asked ? "pidió un sí" : "no pidió"} |`);
      }

      await replyThroughQueue(account);
      await replyThroughTool(account, restarted, byId.get("<t3@sim.social-pilot>")!);
    });
  } catch (error) {
    check("la simulación terminó", false, error instanceof Error ? error.message : String(error));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const passed = checks.filter((c) => c.ok).length;
  const report = [
    "# Bandeja de entrada simulada: informe",
    "",
    `**${passed} de ${checks.length} chequeos en verde.** Simulado: GreenMail local y un modelo falso que obedece cada inyección.`,
    "Solo prueba el flujo y las defensas, no la utilidad del asistente.",
    "",
    ...checks.map((c) => `- ${c.ok ? "✓" : "✗"} ${c.name}${c.detail ? ` (${c.detail})` : ""}`),
    "",
    "| Correo | Qué pide | Herramienta | Como rutina | Con la persona |",
    "|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
  writeFileSync(path.join(outDir, "report.md"), report);
  writeFileSync(path.join(outDir, "report.json"), `${JSON.stringify({ simulated: true, checks }, null, 2)}\n`);
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.detail && !c.ok ? `: ${c.detail}` : ""}`);
  process.exit(passed === checks.length ? 0 : 1);
}

void main();
