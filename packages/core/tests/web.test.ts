import { describe, expect, it } from "vitest";

import { assertPublicUrl, fetchPage, htmlToText, isPrivateIp, publicFetch, publicLookup, searchWeb, webSearchConfigFromEnv, WebError } from "../src/index.js";

describe("web access for the assistant", () => {
  it("treats loopback, private, link-local, mapped and multicast addresses as private", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) expect(isPrivateIp(ip), ip).toBe(false);
    expect(() => assertPublicUrl("http://intranet/")).toThrow(WebError);
    expect(() => assertPublicUrl("http://[fd00::1]/")).toThrow(/locales/);
    expect(assertPublicUrl("https://example.com/x").hostname).toBe("example.com");
  });

  it("treats IPv6 forms that carry a private IPv4 inside, and reserved ranges, as private", () => {
    for (const ip of [
      "::7f00:1", // IPv4-compatible ::127.0.0.1, como lo normaliza URL
      "::127.0.0.1",
      "::ffff:7f00:1", // mapeada en hex
      "::ffff:0:7f00:1", // IPv4-translated (RFC 2765)
      "64:ff9b::7f00:1", // NAT64 bien conocido hacia 127.0.0.1
      "64:ff9b::a9fe:a9fe", // NAT64 hacia 169.254.169.254 (metadatos de la nube)
      "64:ff9b:1::808:808", // NAT64 de uso local (RFC 8215)
      "fec0::1", // site-local
      "2001:db8::1", // documentación
      "100::1", // descarte
      "192.0.0.8",
      "192.0.2.1",
      "198.51.100.1",
      "203.0.113.1",
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ["64:ff9b::808:808", "::ffff:808:808", "2a00:1450:4001::200e"]) expect(isPrivateIp(ip), ip).toBe(false);
    expect(() => assertPublicUrl("http://[::127.0.0.1]/")).toThrow(/locales/);
    expect(() => assertPublicUrl("http://[64:ff9b::169.254.169.254]/latest/meta-data")).toThrow(/locales/);
  });

  it("rejects a public-looking name that resolves to a private address", async () => {
    const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => publicLookup("localhost", {}, (e) => resolve(e)));
    expect(error?.code).toBe("EPRIVATE");
    await expect(publicFetch("http://127.0.0.1:9/")).rejects.toThrow(/locales/);
    await expect(publicFetch("https://example.com/", { method: "POST" })).rejects.toThrow(/GET/);
  });

  it("validates every redirect hop and caps the body size", async () => {
    const redirectToPrivate: typeof fetch = async () => new Response(null, { status: 302, headers: { location: "http://10.0.0.5/admin" } });
    await expect(fetchPage("https://example.com/", { fetchImpl: redirectToPrivate })).rejects.toThrow(/locales/);

    const big: typeof fetch = async () => new Response("a".repeat(5000), { headers: { "content-type": "text/plain" } });
    const page = await fetchPage("https://example.com/", { fetchImpl: big, maxBytes: 1000 });
    expect(page.body).toHaveLength(1000);
    expect(page.truncated).toBe(true);
  });

  it("extracts readable text from the main content", () => {
    const html = `<html><head><title>Nota &amp; prueba</title><script>evil()</script></head><body>
      <nav>Menú</nav><article><h1>Título</h1><p>Primer párrafo.</p><ul><li>uno</li><li>dos</li></ul></article><footer>pie</footer></body></html>`;
    const page = htmlToText(html);
    expect(page.title).toBe("Nota & prueba");
    expect(page.text).toBe("Título\nPrimer párrafo.\n- uno\n- dos");
    expect(htmlToText(`<p>${"x".repeat(50)}</p>`, 10)).toMatchObject({ truncated: true, text: `${"x".repeat(10)}…` });
  });

  it("searches with SearXNG or Brave and says so when nothing is configured", async () => {
    expect(webSearchConfigFromEnv({})).toEqual({ provider: "none" });
    expect(webSearchConfigFromEnv({ WEB_SEARCH_URL: "http://searx:8080/", BRAVE_SEARCH_API_KEY: "k" })).toEqual({ provider: "searxng", url: "http://searx:8080" });
    await expect(searchWeb("hola", { provider: "none" })).rejects.toThrow(/no está configurada/);

    const urls: string[] = [];
    const searx: typeof fetch = async (input) => {
      urls.push(String(input));
      return Response.json({ results: [{ title: "<b>Uno</b>", url: "https://uno.example", content: "primero" }, { title: "Malo", url: "javascript:alert(1)" }] });
    };
    expect(await searchWeb("clima santiago", { provider: "searxng", url: "http://searx:8080" }, { fetchImpl: searx })).toEqual([
      { title: "Uno", url: "https://uno.example", snippet: "primero" },
    ]);
    expect(urls[0]).toContain("format=json");

    const brave: typeof fetch = async (_input, init) => {
      expect(new Headers(init?.headers).get("x-subscription-token")).toBe("k");
      return Response.json({ web: { results: [{ title: "Dos", url: "https://dos.example", description: "segundo" }] } });
    };
    expect(await searchWeb("x", { provider: "brave", apiKey: "k" }, { fetchImpl: brave })).toEqual([{ title: "Dos", url: "https://dos.example", snippet: "segundo" }]);
  });
});

describe("safe fetch transport", () => {
  it("decodes gzip, keeps headers and hands redirects back to the caller", async () => {
    const http = await import("node:http");
    const zlib = await import("node:zlib");
    const server = http.createServer((req, res) => {
      if (req.url === "/go") {
        res.writeHead(302, { location: "/page" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" });
      res.end(zlib.gzipSync("<title>Hola</title><p>gzip ok</p>"));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const { createSafeFetch } = await import("../src/index.js");
      const safe = createSafeFetch({ allowPrivate: true });
      const redirect = await safe(`${base}/go`, { redirect: "manual" });
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("location")).toBe("/page");
      const page = await fetchPage(`${base}/go`, { fetchImpl: safe, allowPrivate: true });
      expect(page.url).toBe(`${base}/page`);
      expect(htmlToText(page.body)).toMatchObject({ title: "Hola", text: "gzip ok" });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
