import {
  fetchPage,
  publicFetch,
  stripTags,
  summarizeHtml,
  WebError,
  type Finding,
  type FindingSource,
  type PersonaSources,
} from "@social-pilot/core";

export { assertPublicUrl, decodeEntities, summarizeHtml } from "@social-pilot/core";

/**
 * Investigación de información pública y gratuita sobre la propia persona,
 * siempre con su consentimiento. Solo APIs públicas sin clave (GitHub REST,
 * dev.to, Wikipedia REST) y las páginas que la persona indicó como suyas.
 * Nada de LinkedIn: de ahí solo lo que la persona pegue a mano.
 */

export type ResearchFinding = Omit<Finding, "id">;
export type ResearchResult = {
  findings: ResearchFinding[];
  sources: FindingSource[];
  errors: { source: FindingSource; target: string; message: string }[];
};

export type ResearchDeps = {
  fetchFn?: typeof fetch;
  now?: () => Date;
  /** Solo tests: permite URLs locales. */
  allowPrivateHosts?: boolean;
  githubApi?: string;
  devtoApi?: string;
  wikipediaHost?: (lang: string) => string;
};

export class ResearchError extends WebError {
  constructor(message: string) {
    super(message);
    this.name = "ResearchError";
  }
}

async function fetchLimited(
  fetchImpl: typeof fetch,
  raw: string,
  allowPrivate: boolean,
  accept: string,
): Promise<{ url: string; body: string; contentType: string }> {
  return fetchPage(raw, { fetchImpl, allowPrivate, accept });
}

async function fetchJson<T>(fetchImpl: typeof fetch, url: string, allowPrivate: boolean): Promise<T> {
  const { body } = await fetchLimited(fetchImpl, url, allowPrivate, "application/json");
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new ResearchError("La respuesta no es JSON");
  }
}

/** Títulos y fechas de las últimas entradas de un feed RSS o Atom. */
export function summarizeFeed(xml: string): { title: string; date: string; link: string }[] {
  const items = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].slice(0, 10);
  return items.map((m) => {
    const block = m[0];
    const pick = (tag: string) => {
      const raw = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block)?.[1] ?? "";
      return stripTags(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
    };
    const link = pick("link") || (/<link[^>]+href=["']([^"']+)["']/i.exec(block)?.[1] ?? "");
    return { title: pick("title"), date: pick("pubDate") || pick("published") || pick("updated"), link };
  });
}

type GithubUser = {
  login?: string;
  name?: string | null;
  bio?: string | null;
  company?: string | null;
  blog?: string | null;
  location?: string | null;
  html_url?: string;
  public_repos?: number;
  followers?: number;
  created_at?: string;
};

type GithubRepo = {
  name?: string;
  description?: string | null;
  language?: string | null;
  topics?: string[];
  stargazers_count?: number;
  fork?: boolean;
  archived?: boolean;
  html_url?: string;
  pushed_at?: string;
};

type DevtoArticle = {
  title?: string;
  description?: string;
  url?: string;
  published_at?: string;
  tag_list?: string[] | string;
  positive_reactions_count?: number;
};

type WikiSummary = { title?: string; extract?: string; description?: string; content_urls?: { desktop?: { page?: string } } };

export function createResearcher(deps: ResearchDeps = {}) {
  // Sin fetch inyectado se usa el que valida la IP al conectar (no solo el nombre).
  const fetchImpl = deps.fetchFn ?? (deps.allowPrivateHosts ? globalThis.fetch : publicFetch);
  const now = deps.now ?? (() => new Date());
  const allowPrivate = deps.allowPrivateHosts ?? false;
  const githubApi = (deps.githubApi ?? "https://api.github.com").replace(/\/+$/, "");
  const devtoApi = (deps.devtoApi ?? "https://dev.to/api").replace(/\/+$/, "");
  const wikiHost = deps.wikipediaHost ?? ((lang: string) => `https://${lang}.wikipedia.org`);
  // Las APIs fijas (GitHub, dev.to, Wikipedia) se configuran en código, no por el usuario.
  const trustedJson = <T>(url: string) => fetchJson<T>(fetchImpl, url, true);

  async function github(user: string): Promise<ResearchFinding[]> {
    const login = encodeURIComponent(user);
    const profile = await trustedJson<GithubUser>(`${githubApi}/users/${login}`);
    const repos = await trustedJson<GithubRepo[]>(`${githubApi}/users/${login}/repos?sort=pushed&per_page=50`);
    const fetchedAt = now().toISOString();
    const profileUrl = profile.html_url ?? `https://github.com/${user}`;
    const findings: ResearchFinding[] = [];
    const facts = [
      profile.name ? `Nombre: ${profile.name}` : "",
      profile.bio ? `Bio: ${profile.bio}` : "",
      profile.company ? `Empresa: ${profile.company}` : "",
      profile.location ? `Ubicación: ${profile.location}` : "",
      profile.blog ? `Sitio: ${profile.blog}` : "",
      typeof profile.public_repos === "number" ? `Repositorios públicos: ${profile.public_repos}` : "",
      typeof profile.followers === "number" ? `Seguidores: ${profile.followers}` : "",
    ].filter(Boolean);
    findings.push({ source: "github", url: profileUrl, title: `Perfil de GitHub (${profile.login ?? user})`, text: facts.join("\n"), fetchedAt });

    const own = (Array.isArray(repos) ? repos : []).filter((r) => !r.fork && !r.archived);
    const top = [...own]
      .sort((a, b) => (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0) || (b.pushed_at ?? "").localeCompare(a.pushed_at ?? ""))
      .slice(0, 12);
    if (top.length > 0) {
      const languages = new Map<string, number>();
      const topics = new Map<string, number>();
      for (const r of own) {
        if (r.language) languages.set(r.language, (languages.get(r.language) ?? 0) + 1);
        for (const t of r.topics ?? []) topics.set(t, (topics.get(t) ?? 0) + 1);
      }
      const rank = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k]) => k);
      const lines = top.map(
        (r) =>
          `- ${r.name}${r.language ? ` [${r.language}]` : ""}${r.stargazers_count ? ` ★${r.stargazers_count}` : ""}${r.description ? `: ${r.description}` : ""}`,
      );
      const text = [
        rank(languages).length > 0 ? `Lenguajes: ${rank(languages).join(", ")}` : "",
        rank(topics).length > 0 ? `Temas: ${rank(topics).join(", ")}` : "",
        "Proyectos destacados:",
        ...lines,
      ]
        .filter(Boolean)
        .join("\n");
      findings.push({ source: "github", url: `${profileUrl}?tab=repositories`, title: "Proyectos en GitHub", text, fetchedAt });
    }
    return findings;
  }

  async function devto(user: string): Promise<ResearchFinding[]> {
    const articles = await trustedJson<DevtoArticle[]>(`${devtoApi}/articles?username=${encodeURIComponent(user)}&per_page=15`);
    const fetchedAt = now().toISOString();
    return (Array.isArray(articles) ? articles : []).slice(0, 10).map((a) => {
      const tags = Array.isArray(a.tag_list) ? a.tag_list.join(", ") : (a.tag_list ?? "");
      return {
        source: "devto" as const,
        url: a.url ?? `https://dev.to/${user}`,
        title: `Artículo: ${a.title ?? "(sin título)"}`,
        text: [
          a.published_at ? `Publicado: ${a.published_at.slice(0, 10)}` : "",
          tags ? `Etiquetas: ${tags}` : "",
          a.description ? `Resumen: ${a.description}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        fetchedAt,
      };
    });
  }

  async function wikipedia(title: string): Promise<ResearchFinding[]> {
    const slug = encodeURIComponent(title.trim().replace(/\s+/g, "_"));
    let lastError: unknown = null;
    for (const lang of ["es", "en"]) {
      try {
        const data = await trustedJson<WikiSummary>(`${wikiHost(lang)}/api/rest_v1/page/summary/${slug}`);
        if (!data.extract) continue;
        return [
          {
            source: "wikipedia",
            url: data.content_urls?.desktop?.page ?? `${wikiHost(lang)}/wiki/${slug}`,
            title: `Wikipedia (${lang}): ${data.title ?? title}`,
            text: [data.description ?? "", data.extract].filter(Boolean).join("\n"),
            fetchedAt: now().toISOString(),
          },
        ];
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    return [];
  }

  async function website(raw: string): Promise<ResearchFinding[]> {
    const page = await fetchLimited(fetchImpl, raw, allowPrivate, "text/html,application/xhtml+xml");
    const fetchedAt = now().toISOString();
    if (/xml/.test(page.contentType) && /<(rss|feed)\b/i.test(page.body)) {
      const items = summarizeFeed(page.body);
      return [
        {
          source: "website",
          url: page.url,
          title: `Publicaciones en ${new URL(page.url).hostname}`,
          text: items.map((i) => `- ${i.title}${i.date ? ` (${i.date.slice(0, 16)})` : ""}`).join("\n"),
          fetchedAt,
        },
      ];
    }
    const summary = summarizeHtml(page.body);
    const findings: ResearchFinding[] = [
      { source: "website", url: page.url, title: summary.title || new URL(page.url).hostname, text: summary.text, fetchedAt },
    ];
    if (summary.feed) {
      try {
        const feedUrl = new URL(summary.feed, page.url).toString();
        const feed = await fetchLimited(fetchImpl, feedUrl, allowPrivate, "application/rss+xml,application/atom+xml,text/xml");
        const items = summarizeFeed(feed.body);
        if (items.length > 0) {
          findings.push({
            source: "website",
            url: feedUrl,
            title: `Últimas publicaciones en ${new URL(page.url).hostname}`,
            text: items.map((i) => `- ${i.title}${i.date ? ` (${i.date.slice(0, 16)})` : ""}`).join("\n"),
            fetchedAt,
          });
        }
      } catch {
        // El feed es un extra: si falla, basta con la página.
      }
    }
    return findings;
  }

  /** Corre todas las fuentes configuradas. Una fuente que falla no frena a las demás. */
  async function run(sources: PersonaSources): Promise<ResearchResult> {
    if (!sources.consent) {
      throw new ResearchError("Primero confirma que buscas información pública sobre ti.");
    }
    const tasks: { source: FindingSource; target: string; run: () => Promise<ResearchFinding[]> }[] = [];
    if (sources.github) tasks.push({ source: "github", target: sources.github, run: () => github(sources.github) });
    if (sources.devto) tasks.push({ source: "devto", target: sources.devto, run: () => devto(sources.devto) });
    if (sources.wikipedia) tasks.push({ source: "wikipedia", target: sources.wikipedia, run: () => wikipedia(sources.wikipedia) });
    for (const url of sources.urls) tasks.push({ source: "website", target: url, run: () => website(url) });
    if (tasks.length === 0) throw new ResearchError("Agrega al menos una fuente: GitHub, dev.to, Wikipedia o una URL tuya.");

    const results = await Promise.allSettled(tasks.map((t) => t.run()));
    const findings: ResearchFinding[] = [];
    const errors: ResearchResult["errors"] = [];
    results.forEach((result, index) => {
      const task = tasks[index]!;
      if (result.status === "fulfilled") findings.push(...result.value.filter((f) => f.text.trim() !== ""));
      else errors.push({ source: task.source, target: task.target, message: result.reason instanceof Error ? result.reason.message : String(result.reason) });
    });
    // Una fuente se reemplaza solo si todas sus consultas respondieron; si no,
    // se conservan sus hallazgos anteriores y se informa el error.
    const failed = new Set(errors.map((e) => e.source));
    const replaced = [...new Set(tasks.map((t) => t.source))].filter((s) => !failed.has(s));
    return { findings: findings.filter((f) => replaced.includes(f.source)), sources: replaced, errors };
  }

  return { run, github, devto, wikipedia, website };
}
