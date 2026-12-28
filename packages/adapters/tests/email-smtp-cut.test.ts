import net from "node:net";

import { describe, expect, it } from "vitest";

import { createEmailReplyExecutor, createImapSource, createSmtpSender, parseRawEmail, type EmailAccountConfig } from "../src/email/index.js";

/** Servidor SMTP mínimo que recibe el mensaje y corta la conexión sin contestar. */
async function startCuttingSmtp() {
  let received = 0;
  const server = net.createServer((socket) => {
    socket.on("error", () => undefined);
    socket.write("220 simulado\r\n");
    let data = false;
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      for (;;) {
        if (data) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end < 0) return;
          received += 1; // El mensaje ya es del servidor: se corta antes de contestar.
          socket.destroy();
          return;
        }
        const eol = buffer.indexOf("\r\n");
        if (eol < 0) return;
        const line = buffer.slice(0, eol).toUpperCase();
        buffer = buffer.slice(eol + 2);
        if (line.startsWith("EHLO")) socket.write("250-simulado\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH")) socket.write("235 ok\r\n");
        else if (line === "DATA") {
          data = true;
          socket.write("354 dale\r\n");
        } else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return { port, received: () => received, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const account = (port: number): EmailAccountConfig => {
  const server = { host: "127.0.0.1", port, secure: false, user: "yo@example.com", pass: "simulado" };
  return { imap: server, smtp: server, from: "yo@example.com", allowInsecure: true };
};
const payload = { connector: "email", connectorName: "Correo", tool: "email_send", args: { to: ["ana@example.com"], subject: "Re: hola", text: "Gracias" }, summary: "" };

describe("respuesta de correo con el nodemailer real", () => {
  it("si el servidor recibió el mensaje y cortó sin contestar, es incierto: reintentar lo duplicaría", async () => {
    const smtp = await startCuttingSmtp();
    try {
      await expect(createEmailReplyExecutor(createSmtpSender(account(smtp.port)))(payload)).rejects.toMatchObject({ name: "UncertainResultError" });
      expect(smtp.received()).toBe(1);
    } finally {
      await smtp.close();
    }
  });

  it("si no hay nadie escuchando, seguro no salió y se puede reintentar", async () => {
    const smtp = await startCuttingSmtp();
    await smtp.close();
    await expect(createEmailReplyExecutor(createSmtpSender(account(smtp.port)))(payload)).rejects.toMatchObject({ name: "NotSentError", retryable: true });
  });
});

describe("lectura por IMAP sin TLS directo", () => {
  it("si el servidor no ofrece STARTTLS, no manda la clave en texto plano", async () => {
    const lines: string[] = [];
    const server = net.createServer((socket) => {
      socket.on("error", () => undefined);
      socket.write("* OK simulado\r\n");
      socket.on("data", (chunk) => {
        for (const line of chunk.toString().split("\r\n").filter(Boolean)) {
          lines.push(line);
          const tag = line.split(" ")[0];
          if (/ CAPABILITY$/i.test(line)) socket.write("* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n");
          socket.write(`${tag} OK listo\r\n`);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { allowInsecure: _, ...config } = account((server.address() as net.AddressInfo).port);
      await expect(createImapSource(config).fetchNew()).rejects.toThrow();
      expect(lines.some((l) => /LOGIN|AUTHENTICATE/i.test(l))).toBe(false);
    } finally {
      server.close();
    }
  });
});

describe("correos raros que no pueden perderse ni trabar la bandeja", () => {
  it("recorta un nombre larguísimo y una lista enorme de destinatarios a lo que acepta la bandeja", async () => {
    const to = Array.from({ length: 150 }, (_, i) => `p${i}@example.com`).join(",\r\n ");
    const raw = Buffer.from(`From: "${"N".repeat(300)}" <ana@example.com>\r\nTo: ${to}\r\nSubject: Hola\r\nMessage-ID: <a@x>\r\n\r\nhola\r\n`);
    const msg = await parseRawEmail(raw, "x");
    expect(msg?.from.name?.length).toBe(200);
    expect(msg?.to).toHaveLength(100);
  });

  it("la fecha es la de llegada al servidor, no la que escribió quien lo manda", async () => {
    const raw = Buffer.from("From: ana@example.com\r\nDate: Thu, 01 Jan 1970 00:00:00 +0000\r\nMessage-ID: <b@x>\r\n\r\nhola\r\n");
    const msg = await parseRawEmail(raw, "x", new Date("2026-12-27T10:00:00Z"));
    expect(msg?.receivedAt).toBe("2026-12-27T10:00:00.000Z");
  });
});
