import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import zlib from "node:zlib";

import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

/**
 * Lectura de la web abierta para el asistente (búsquedas, leer una página) y la
 * investigación del perfil. El backend corre en la red de la persona: nada de
 * esto puede servir para leer servicios internos (SSRF).
 */

export class WebError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebError";
  }
}

export const WEB_USER_AGENT = "social-pilot/0.1 (asistente personal; +https://github.com/iacastillo90/social-pilot)";
export const MAX_PAGE_BYTES = 1_500_000;
const TIMEOUT_MS = 12_000;

function ipv4Private(ip: string): boolean {
  const [a = 0, b = 0, c = 0] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** Los 8 grupos de 16 bits de una IPv6 (también con IPv4 al final), o undefined si no es válida. */
function ipv6Groups(ip: string): number[] | undefined {
  let text = ip.toLowerCase().split("%")[0] ?? "";
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted?.[1]) {
    if (!net.isIPv4(dotted[1])) return undefined;
    const [a = 0, b = 0, c = 0, d = 0] = dotted[1].split(".").map(Number);
    text = `${text.slice(0, -dotted[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const parse = (part: string | undefined) => (part ? part.split(":").map((g) => parseInt(g, 16)) : []);
  const head = parse(halves[0]);
  const tail = parse(halves[1]);
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array<number>(Math.max(fill, 0)).fill(0), ...tail];
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : undefined;
}

function groupsToIpv4(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/**
 * La IPv4 que lleva dentro una IPv6 compatible (`::a.b.c.d`), mapeada
 * (`::ffff:`), traducida (`::ffff:0:`) o NAT64 (`64:ff9b::/96`); undefined si no
 * lleva ninguna. Una pasarela NAT64 o la propia pila entregan el paquete a esa IPv4.
 */
export function embeddedIpv4(ip: string): string | undefined {
  const g = net.isIPv6(ip) ? ipv6Groups(ip) : undefined;
  if (!g) return undefined;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const zeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0;
  const inside =
    (zeroPrefix && g4 === 0 && (g5 === 0 || g5 === 0xffff)) || // compatible (también :: y ::1) y mapeada
    (zeroPrefix && g4 === 0xffff && g5 === 0) || // traducida
    (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0); // NAT64
  return inside ? groupsToIpv4(g6, g7) : undefined;
}

/**
 * IPv6 privada o reservada. También mira la IPv4 que algunas formas llevan
 * dentro (compatible `::a.b.c.d`, mapeada `::ffff:`, traducida `::ffff:0:` y
 * NAT64 `64:ff9b::/96`), porque una pasarela NAT64 o la propia pila la entregan
 * a esa IPv4: `[64:ff9b::a9fe:a9fe]` llega a los metadatos de la nube.
 */
function ipv6Private(ip: string): boolean {
  const g = ipv6Groups(ip);
  if (!g) return true;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0] = g;
  const zeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0;
  // `::` y `::1` dan 0.0.0.x, que también es privada.
  const inside = embeddedIpv4(ip);
  if (inside !== undefined) return ipv4Private(inside);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return true; // NAT64 de uso local (RFC 8215)
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // descarte (RFC 6666)
  if (g0 === 0x2001 && g1 === 0xdb8) return true; // documentación
  return (
    zeroPrefix || // el resto de ::/64 no es enrutable
    (g0 & 0xfe00) === 0xfc00 || // fc00::/7 única local
    (g0 & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (g0 & 0xffc0) === 0xfec0 || // fec0::/10 site-local (obsoleta)
    (g0 & 0xff00) === 0xff00 // multicast
  );
}

/** Loopback, redes privadas, link-local, CGNAT, multicast y reservadas (IPv4 e IPv6). */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) return ipv4Private(ip);
  if (net.isIPv6(ip)) return ipv6Private(ip);
  return false;
}

/** Acepta solo http(s) hacia hosts públicos, sin usuario ni contraseña en la URL. */
export function assertPublicUrl(raw: string, allowPrivate = false): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebError(`URL inválida: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new WebError(`Solo se aceptan URLs http o https: ${raw}`);
  if (url.username || url.password) throw new WebError("La URL no puede llevar usuario ni contraseña.");
  if (allowPrivate) return url;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    (!host.includes(".") && !host.includes(":")) ||
    isPrivateIp(host)
  ) {
    throw new WebError(`No se consultan direcciones locales o privadas: ${url.hostname}`);
  }
  return url;
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/** `lookup` para http(s) que rechaza un nombre público que resuelve a una IP privada (DNS rebinding). */
export function publicLookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback): void {
  dns.lookup(hostname, options, (error, address, family) => {
    if (error) return callback(error, address, family);
    const addresses = Array.isArray(address) ? address.map((a) => a.address) : [address];
    if (addresses.some(isPrivateIp)) {
      const blocked = new WebError(`No se consultan direcciones locales o privadas: ${hostname}`) as NodeJS.ErrnoException;
      blocked.code = "EPRIVATE";
      return callback(blocked, address, family);
    }
    callback(null, address, family);
  });
}

/**
 * `fetch` para la web pública: verifica la IP al conectar (no solo el nombre),
 * no sigue redirecciones (lo decide quien llama) y descomprime gzip, deflate y br.
 * Solo GET y HEAD.
 */
export const publicFetch: typeof fetch = createSafeFetch();

/** Igual que `publicFetch`; `allowPrivate` solo para tests del transporte. */
export function createSafeFetch(options: { allowPrivate?: boolean } = {}): typeof fetch {
  return (input, init) => safeFetch(input, init ?? {}, options.allowPrivate ?? false);
}

async function safeFetch(input: string | URL | Request, init: RequestInit, allowPrivate: boolean): Promise<Response> {
  const url = assertPublicUrl(input instanceof Request ? input.url : String(input), allowPrivate);
  const method = (init.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") throw new WebError("publicFetch solo hace GET o HEAD.");
  const headers: Record<string, string> = { "accept-encoding": "gzip, deflate, br" };
  new Headers(init.headers).forEach((value, key) => {
    headers[key] = value;
  });

  return new Promise<Response>((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const lookup = allowPrivate ? undefined : (publicLookup as never);
    const req = client.request(url, { method, headers, ...(lookup ? { lookup } : {}), signal: init.signal ?? undefined }, (res) => {
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        for (const v of Array.isArray(value) ? value : [value]) responseHeaders.append(key, v);
      }
      const status = res.statusCode ?? 502;
      const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
      const decoded =
        encoding === "gzip" || encoding === "x-gzip"
          ? res.pipe(zlib.createGunzip())
          : encoding === "deflate"
            ? res.pipe(zlib.createInflate())
            : encoding === "br"
              ? res.pipe(zlib.createBrotliDecompress())
              : res;
      if (decoded !== res) {
        responseHeaders.delete("content-encoding");
        responseHeaders.delete("content-length");
      }
      const noBody = method === "HEAD" || status === 204 || status === 304 || status < 200;
      if (noBody) res.resume();
      resolve(
        new Response(noBody ? null : (Readable.toWeb(decoded) as ReadableStream<Uint8Array>), {
          status: status < 200 ? 502 : status,
          headers: responseHeaders,
        }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

export type FetchPageOptions = {
  fetchImpl?: typeof fetch | undefined;
  /** Solo tests o APIs fijas del código: permite hosts locales. */
  allowPrivate?: boolean | undefined;
  accept?: string | undefined;
  maxBytes?: number | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
};

export type FetchedPage = { url: string; body: string; contentType: string; truncated: boolean };

/** GET con límite de tamaño y tiempo, siguiendo hasta 4 redirecciones y validando cada destino. */
export async function fetchPage(raw: string, options: FetchPageOptions = {}): Promise<FetchedPage> {
  const allowPrivate = options.allowPrivate ?? false;
  const fetchImpl = options.fetchImpl ?? (allowPrivate ? globalThis.fetch : publicFetch);
  const maxBytes = options.maxBytes ?? MAX_PAGE_BYTES;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let current = assertPublicUrl(raw, allowPrivate);
  for (let hop = 0; hop < 5; hop++) {
    let res: Response;
    try {
      res = await fetchImpl(current.toString(), {
        headers: { "User-Agent": WEB_USER_AGENT, Accept: options.accept ?? "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5" },
        redirect: "manual",
        signal,
      });
    } catch (error) {
      if (error instanceof WebError) throw error;
      const cause = (error as { cause?: unknown }).cause;
      if (cause instanceof WebError) throw cause;
      throw new WebError(`No se pudo conectar: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (!location) throw new WebError(`Redirección sin destino (${res.status})`);
      current = assertPublicUrl(new URL(location, current).toString(), allowPrivate);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new WebError(`Respondió ${res.status}`);
    }
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (size + value.length > maxBytes) {
          chunks.push(value.subarray(0, maxBytes - size));
          truncated = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
        size += value.length;
        chunks.push(value);
      }
    }
    return {
      url: current.toString(),
      body: Buffer.concat(chunks).toString("utf-8"),
      contentType: res.headers.get("content-type") ?? "",
      truncated,
    };
  }
  throw new WebError("Demasiadas redirecciones");
}

/* ---------- HTML a texto ---------- */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) return safeCodePoint(parseInt(code.slice(2), 16));
    if (code.startsWith("#")) return safeCodePoint(parseInt(code.slice(1), 10));
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

function safeCodePoint(code: number): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
}

export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

export function metaContent(html: string, key: string): string {
  const re = new RegExp(`<meta[^>]+(?:name|property)=["']${key}["'][^>]*>`, "i");
  const tag = re.exec(html)?.[0];
  if (!tag) return "";
  return decodeEntities(/content=["']([^"']*)["']/i.exec(tag)?.[1] ?? "").trim();
}

function withoutChrome(html: string): string {
  return html
    .replace(/<(head|title|script|style|noscript|svg|nav|footer|header|form|aside|iframe|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
}

/** Título, descripción, encabezados y un extracto del texto visible de una página. */
export function summarizeHtml(html: string): { title: string; text: string; feed: string | null } {
  const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "") || metaContent(html, "og:title");
  const description = metaContent(html, "description") || metaContent(html, "og:description");
  const body = withoutChrome(html);
  const headings = [...body.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)]
    .map((m) => stripTags(m[1] ?? ""))
    .filter((h) => h.length > 1 && h.length < 160)
    .slice(0, 12);
  const visible = stripTags(body).slice(0, 2_500);
  const feedTag = /<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/i.exec(html)?.[0];
  const feed = feedTag ? (/href=["']([^"']+)["']/i.exec(feedTag)?.[1] ?? null) : null;
  const parts = [
    description ? `Descripción: ${description}` : "",
    headings.length > 0 ? `Secciones: ${headings.join(" · ")}` : "",
    visible ? `Texto: ${visible}` : "",
  ].filter(Boolean);
  return { title: title.slice(0, 300), text: parts.join("\n"), feed };
}

/** Mínimo de texto para creerle a Readability; con menos, sigue el corte propio. */
const READABLE_MIN_CHARS = 200;

/**
 * El artículo de la página según Readability, como HTML, o undefined si no encontró
 * uno claro. `linkedom` arma el DOM sin ejecutar nada de la página. Cualquier error
 * vuelve al corte propio: nunca rompe la lectura.
 */
export function readableHtml(html: string): string | undefined {
  try {
    const { document } = parseHTML(html);
    const article = new Readability(document as never, { charThreshold: READABLE_MIN_CHARS }).parse();
    if (!article?.content || (article.textContent ?? "").trim().length < READABLE_MIN_CHARS) return undefined;
    return article.content;
  } catch {
    return undefined;
  }
}

/**
 * Texto legible de una página para que el modelo lo lea o lo resuma: prefiere
 * `<article>` o `<main>`, conserva los párrafos y corta en `maxChars`.
 */
export function htmlToText(html: string, maxChars = 12_000): { title: string; text: string; truncated: boolean } {
  const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "") || metaContent(html, "og:title");
  const cleaned = withoutChrome(html);
  // Primero Readability (Mozilla, Apache-2.0): deja el artículo y saca menús, avisos y pies.
  const article = readableHtml(cleaned);
  const main =
    article ?? /<article\b[\s\S]*?<\/article>/i.exec(cleaned)?.[0] ?? /<main\b[\s\S]*?<\/main>/i.exec(cleaned)?.[0] ?? cleaned;
  const text = decodeEntities(
    main
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr|section|blockquote|pre)>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "- ")
      .replace(/<[^>]+>/g, " "),
  )
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  const truncated = text.length > maxChars;
  return { title: title.slice(0, 300), text: truncated ? `${text.slice(0, maxChars)}…` : text, truncated };
}

/* ---------- Búsqueda ---------- */

export type WebSearchResult = { title: string; url: string; snippet: string };

export type WebSearchConfig =
  | { provider: "searxng"; url: string }
  | { provider: "brave"; apiKey: string }
  | { provider: "none" };

/**
 * Proveedor de búsqueda según el entorno: `WEB_SEARCH_URL` (SearXNG propio, sin
 * costo) o `BRAVE_SEARCH_API_KEY`. Sin ninguno, la búsqueda responde que no está
 * configurada en vez de inventar resultados.
 */
export function webSearchConfigFromEnv(env: NodeJS.ProcessEnv = process.env): WebSearchConfig {
  const searx = env.WEB_SEARCH_URL?.trim();
  if (searx) return { provider: "searxng", url: searx.replace(/\/+$/, "") };
  const brave = env.BRAVE_SEARCH_API_KEY?.trim();
  if (brave) return { provider: "brave", apiKey: brave };
  return { provider: "none" };
}

export async function searchWeb(
  query: string,
  config: WebSearchConfig,
  options: { limit?: number | undefined; fetchImpl?: typeof fetch | undefined; signal?: AbortSignal | undefined; language?: string | undefined } = {},
): Promise<WebSearchResult[]> {
  const q = query.trim();
  if (!q) throw new WebError("La búsqueda está vacía.");
  const limit = Math.min(Math.max(options.limit ?? 5, 1), 10);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
  const lang = options.language ?? "es";

  let res: Response;
  try {
    if (config.provider === "searxng") {
      // SearXNG suele correr en la red local de la persona: lo configura ella, no el modelo.
      const url = new URL(`${config.url}/search`);
      url.searchParams.set("q", q);
      url.searchParams.set("format", "json");
      url.searchParams.set("language", lang);
      res = await fetchImpl(url, { headers: { Accept: "application/json", "User-Agent": WEB_USER_AGENT }, signal });
    } else if (config.provider === "brave") {
      const url = new URL("https://api.search.brave.com/res/v1/web/search");
      url.searchParams.set("q", q);
      url.searchParams.set("count", String(limit));
      url.searchParams.set("search_lang", lang);
      res = await fetchImpl(url, { headers: { Accept: "application/json", "X-Subscription-Token": config.apiKey }, signal });
    } else {
      throw new WebError("La búsqueda web no está configurada (WEB_SEARCH_URL o BRAVE_SEARCH_API_KEY).");
    }
  } catch (error) {
    if (error instanceof WebError) throw error;
    throw new WebError(`No se pudo buscar: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!res.ok) throw new WebError(`El buscador respondió ${res.status}`);
  const data = (await res.json().catch(() => ({}))) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  const raw =
    config.provider === "brave"
      ? (data.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.description }))
      : (data.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.content }));
  return raw
    .filter((r): r is { title: string; url: string; snippet: string | undefined } => Boolean(r.title && r.url && /^https?:\/\//.test(r.url)))
    .slice(0, limit)
    .map((r) => ({ title: stripTags(r.title).slice(0, 200), url: r.url, snippet: stripTags(r.snippet ?? "").slice(0, 400) }));
}
