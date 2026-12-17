import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ExternalLink, Globe, PenLine, Plus, RefreshCw, Save, Sparkles, Trash2, X } from "lucide-react";

import {
  ApiError,
  personaApi,
  type Finding,
  type FindingSource,
  type Insight,
  type InsightKind,
  type Persona,
} from "./api";
import { Empty, ErrorNote, Loading, Pill, type ToastFn } from "./ui";

const KIND_LABEL: Record<InsightKind, string> = {
  summary: "Resumen",
  headline: "Titulares posibles",
  experience: "Experiencia",
  education: "Formación",
  skill: "Habilidades",
  achievement: "Logros",
  topic: "Temas sobre los que puedes publicar",
  interest: "Intereses",
  tone: "Tono y voz",
};

const KIND_ORDER: InsightKind[] = ["summary", "headline", "experience", "education", "achievement", "skill", "topic", "interest", "tone"];
/** Tipos que se muestran como etiquetas cortas en vez de párrafos. */
const CHIP_KINDS = new Set<InsightKind>(["skill", "topic", "interest"]);

const SOURCE_LABEL: Record<FindingSource, string> = {
  github: "GitHub",
  devto: "dev.to",
  website: "Sitio web",
  wikipedia: "Wikipedia",
  manual: "Nota tuya",
};

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const when = (iso: string) => new Date(iso).toLocaleString();

type Props = { toast: ToastFn; persona: Persona; setPersona: (p: Persona) => void };

/** Etiqueta de una fuente de un dato, para mostrar de dónde salió. */
function sourceName(persona: Persona, id: string): { label: string; url?: string } {
  if (id === "cv") return { label: persona.cv ? `CV · ${persona.cv.filename}` : "CV (ya borrado)" };
  if (id === "manual") return { label: "Escrito por ti" };
  const f = persona.findings.find((x) => x.id === id);
  return f ? { label: `${SOURCE_LABEL[f.source]} · ${f.title}`, ...(f.url ? { url: f.url } : {}) } : { label: "Fuente borrada" };
}

/* ---------------- Perfil formal ---------------- */

export function FormalProfileTab({ toast, persona, setPersona }: Props) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState<InsightKind | null>(null);
  const [newText, setNewText] = useState("");

  const hasInputs = Boolean(persona.cv) || persona.findings.length > 0;

  async function synthesize() {
    setBusy(true);
    try {
      const r = await personaApi.synthesize();
      setPersona(r.persona);
      toast(
        r.discarded > 0
          ? `Perfil armado con ${r.added} datos. Se descartaron ${r.discarded} sin fuente.`
          : `Perfil armado con ${r.added} datos.`,
        { tone: "ok" },
      );
    } catch (e) {
      toast(errorText(e, "No se pudo armar el perfil"), { tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function save(i: Insight) {
    try {
      setPersona((await personaApi.updateInsight(i.id, draft)).persona);
      setEditing(null);
      toast("Dato corregido", { tone: "ok" });
    } catch (e) {
      toast(errorText(e, "No se pudo guardar"), { tone: "error" });
    }
  }

  async function remove(i: Insight) {
    try {
      setPersona((await personaApi.removeInsight(i.id)).persona);
      toast("Dato borrado");
    } catch (e) {
      toast(errorText(e, "No se pudo borrar"), { tone: "error" });
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!adding || newText.trim() === "") return;
    try {
      setPersona((await personaApi.addInsight(adding, newText.trim())).persona);
      setAdding(null);
      setNewText("");
    } catch (err) {
      toast(errorText(err, "No se pudo agregar"), { tone: "error" });
    }
  }

  const sources = (i: Insight) => (
    <span className="insight-sources">
      {i.sources.length === 0 && <small className="fine">Sin fuente</small>}
      {i.sources.map((id) => {
        const s = sourceName(persona, id);
        return s.url ? (
          <a key={id} href={s.url} target="_blank" rel="noreferrer noopener" className="insight-source">
            {s.label} <ExternalLink size={11} aria-hidden="true" />
          </a>
        ) : (
          <span key={id} className="insight-source">
            {s.label}
          </span>
        );
      })}
    </span>
  );

  const item = (i: Insight) => {
    const isEditing = editing === i.id;
    return (
      <li key={i.id} className="insight">
        {isEditing ? (
          <form
            className="field-edit"
            onSubmit={(e) => {
              e.preventDefault();
              void save(i);
            }}
          >
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={i.kind === "summary" ? 5 : 2} autoFocus />
            <div className="field-edit-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn primary">
                <Save size={14} /> Guardar
              </button>
            </div>
          </form>
        ) : (
          <>
            <p className="insight-text">{i.text}</p>
            <div className="insight-meta">
              <Pill tone={i.origin === "manual" ? "info" : "mute"}>{i.origin === "manual" ? "confirmado por ti" : "propuesto"}</Pill>
              {sources(i)}
              <small className="field-date">{when(i.updatedAt)}</small>
              <span className="insight-actions">
                <button
                  className="btn ghost"
                  title="Corregir"
                  aria-label="Corregir"
                  onClick={() => {
                    setEditing(i.id);
                    setDraft(i.text);
                  }}
                >
                  <PenLine size={14} />
                </button>
                <button className="btn ghost danger" title="Borrar" aria-label="Borrar" onClick={() => remove(i)}>
                  <Trash2 size={14} />
                </button>
              </span>
            </div>
          </>
        )}
      </li>
    );
  };

  const chip = (i: Insight) => (
    <span key={i.id} className={`chip insight-chip ${i.origin}`} title={i.sources.map((id) => sourceName(persona, id).label).join(" · ")}>
      {i.text}
      <button className="chip-x" aria-label={`Borrar ${i.text}`} onClick={() => remove(i)}>
        <X size={12} />
      </button>
    </span>
  );

  return (
    <div className="persona">
      <div className="callout panel">
        <div>
          <b>Tu perfil formal</b>
          <p className="fine">
            El asistente lo arma con tu CV y la información pública que autorizaste, usando el modelo de Ajustes &gt; Asistente. Cada
            dato muestra su fuente; lo que corrijas o agregues se respeta al volver a generarlo.
            {persona.synthesis && ` Última vez: ${when(persona.synthesis.at)} con ${persona.synthesis.model}.`}
          </p>
        </div>
        <button className="btn primary" onClick={synthesize} disabled={busy || !hasInputs}>
          <Sparkles size={14} /> {busy ? "Armando…" : persona.insights.length > 0 ? "Volver a generar" : "Armar mi perfil"}
        </button>
      </div>
      {!hasInputs && (
        <Empty title="Faltan fuentes">
          Sube tu CV en <a href="#/perfil/datos">Datos y materiales</a> o busca información en <a href="#/perfil/fuentes">Fuentes públicas</a>.
        </Empty>
      )}

      {KIND_ORDER.map((kind) => {
        const items = persona.insights.filter((i) => i.kind === kind);
        if (items.length === 0 && adding !== kind && persona.insights.length === 0) return null;
        return (
          <section key={kind} className="insight-group">
            <header className="insight-group-h">
              <h3>{KIND_LABEL[kind]}</h3>
              <button className="btn ghost" onClick={() => setAdding(adding === kind ? null : kind)}>
                <Plus size={14} /> Agregar
              </button>
            </header>
            {adding === kind && (
              <form className="field-edit" onSubmit={add}>
                <textarea value={newText} onChange={(e) => setNewText(e.target.value)} rows={2} autoFocus placeholder={`Nuevo dato: ${KIND_LABEL[kind].toLowerCase()}`} />
                <div className="field-edit-actions">
                  <button type="button" className="btn ghost" onClick={() => setAdding(null)}>
                    Cancelar
                  </button>
                  <button type="submit" className="btn primary">
                    <Plus size={14} /> Agregar
                  </button>
                </div>
              </form>
            )}
            {items.length === 0 ? (
              <p className="fine">Sin datos todavía.</p>
            ) : CHIP_KINDS.has(kind) ? (
              <div className="chips">{items.map(chip)}</div>
            ) : (
              <ul className="insight-list">{items.map(item)}</ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

/* ---------------- Fuentes públicas ---------------- */

export function SourcesTab({ toast, persona, setPersona }: Props) {
  const s = persona.sources;
  const [form, setForm] = useState({ github: s.github, devto: s.devto, wikipedia: s.wikipedia, urls: s.urls.join("\n") });
  const [saving, setSaving] = useState(false);
  const [researching, setResearching] = useState(false);
  const [errors, setErrors] = useState<{ source: FindingSource; target: string; message: string }[]>([]);
  const [note, setNote] = useState({ title: "", text: "", url: "" });

  const patch = () => ({
    github: form.github,
    devto: form.devto,
    wikipedia: form.wikipedia,
    urls: form.urls
      .split(/\n|,/)
      .map((u) => u.trim())
      .filter(Boolean),
  });

  async function toggleConsent(consent: boolean) {
    try {
      setPersona((await personaApi.saveSources({ consent })).persona);
    } catch (e) {
      toast(errorText(e, "No se pudo guardar"), { tone: "error" });
    }
  }

  async function saveSources(e?: FormEvent) {
    e?.preventDefault();
    setSaving(true);
    try {
      setPersona((await personaApi.saveSources(patch())).persona);
      toast("Fuentes guardadas", { tone: "ok" });
    } catch (err) {
      toast(errorText(err, "No se pudo guardar"), { tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  async function research() {
    setResearching(true);
    try {
      await personaApi.saveSources(patch());
      const r = await personaApi.research();
      setPersona(r.persona);
      setErrors(r.errors);
      toast(`Se encontraron ${r.found} datos públicos${r.errors.length ? `; ${r.errors.length} fuente(s) fallaron` : ""}`, {
        tone: r.errors.length ? "error" : "ok",
      });
    } catch (e) {
      toast(errorText(e, "No se pudo buscar"), { tone: "error" });
    } finally {
      setResearching(false);
    }
  }

  async function removeFinding(f: Finding) {
    try {
      setPersona((await personaApi.removeFinding(f.id)).persona);
      toast("Dato borrado");
    } catch (e) {
      toast(errorText(e, "No se pudo borrar"), { tone: "error" });
    }
  }

  async function addNote(e: FormEvent) {
    e.preventDefault();
    try {
      setPersona((await personaApi.addNote({ title: note.title.trim(), text: note.text.trim(), ...(note.url.trim() ? { url: note.url.trim() } : {}) })).persona);
      setNote({ title: "", text: "", url: "" });
      toast("Nota agregada", { tone: "ok" });
    } catch (err) {
      toast(errorText(err, "No se pudo agregar"), { tone: "error" });
    }
  }

  async function forgetCv() {
    try {
      setPersona((await personaApi.forgetCv()).persona);
      toast("Texto del CV olvidado");
    } catch (e) {
      toast(errorText(e, "No se pudo borrar"), { tone: "error" });
    }
  }

  const field = (key: "github" | "devto" | "wikipedia", label: string, placeholder: string, help: ReactNode) => (
    <div className="field">
      <label htmlFor={`src-${key}`}>{label}</label>
      <input id={`src-${key}`} value={form[key]} placeholder={placeholder} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
      <small className="fine">{help}</small>
    </div>
  );

  return (
    <div className="persona">
      <label className="consent panel">
        <input type="checkbox" checked={s.consent} onChange={(e) => toggleConsent(e.target.checked)} />
        <span>
          <b>Busco información pública sobre mí</b>
          <small className="fine">
            Solo se consultan fuentes gratuitas que indicas tú (APIs públicas de GitHub, dev.to y Wikipedia, y tus propias páginas). Nada de LinkedIn ni
            buscadores. Todo queda guardado en tu equipo y puedes borrarlo.
            {s.consentAt && ` Autorizado el ${when(s.consentAt)}.`}
          </small>
        </span>
      </label>

      <form className="cred-form" onSubmit={saveSources}>
        {field("github", "Usuario de GitHub", "tu-usuario", "Perfil, bio, lenguajes y proyectos públicos.")}
        {field("devto", "Usuario de dev.to", "tu-usuario", "Tus artículos publicados.")}
        {field("wikipedia", "Artículo de Wikipedia (si tienes)", "Nombre_Apellido", "El título exacto del artículo.")}
        <div className="field">
          <label htmlFor="src-urls">Tus páginas (una por línea)</label>
          <textarea id="src-urls" rows={3} value={form.urls} placeholder={"https://tu-sitio.dev\nhttps://tu-blog.com/feed.xml"} onChange={(e) => setForm({ ...form, urls: e.target.value })} />
          <small className="fine">Sitio personal, blog, charlas o prensa sobre ti. Si la página tiene RSS, se leen sus últimas entradas.</small>
        </div>
        <div className="form-actions">
          <button type="submit" className="btn ghost" disabled={saving}>
            <Save size={14} /> Guardar
          </button>
          <button type="button" className="btn primary" onClick={research} disabled={researching || !s.consent}>
            <RefreshCw size={14} /> {researching ? "Buscando…" : "Buscar información pública"}
          </button>
        </div>
      </form>

      {errors.length > 0 && (
        <div className="note panel" role="status">
          {errors.map((e) => (
            <p key={`${e.source}-${e.target}`}>
              <b>{SOURCE_LABEL[e.source]}</b> ({e.target}): {e.message}
            </p>
          ))}
        </div>
      )}

      <section className="insight-group">
        <header className="insight-group-h">
          <h3>Lo que se encontró ({persona.findings.length})</h3>
        </header>
        {persona.cv && (
          <article className="finding panel">
            <header className="finding-h">
              <Pill tone="ok">CV</Pill>
              <b>{persona.cv.filename}</b>
              <small className="field-date">
                {persona.cv.chars.toLocaleString()} caracteres · {when(persona.cv.importedAt)}
              </small>
              <button className="btn ghost danger" onClick={forgetCv} title="Olvidar el texto del CV">
                <Trash2 size={14} />
              </button>
            </header>
          </article>
        )}
        {persona.findings.length === 0 && <p className="fine">Aún no hay datos públicos. Agrega tus fuentes y busca.</p>}
        {persona.findings.map((f) => (
          <article key={f.id} className="finding panel">
            <header className="finding-h">
              <Pill tone={f.source === "manual" ? "info" : "mute"}>{SOURCE_LABEL[f.source]}</Pill>
              {f.url ? (
                <a href={f.url} target="_blank" rel="noreferrer noopener">
                  {f.title} <ExternalLink size={11} aria-hidden="true" />
                </a>
              ) : (
                <b>{f.title}</b>
              )}
              <small className="field-date">{when(f.fetchedAt)}</small>
              <button className="btn ghost danger" onClick={() => removeFinding(f)} title="Borrar" aria-label="Borrar">
                <Trash2 size={14} />
              </button>
            </header>
            <pre className="finding-text">{f.text}</pre>
          </article>
        ))}
      </section>

      <section className="insight-group">
        <header className="insight-group-h">
          <h3>
            <Globe size={16} aria-hidden="true" /> Agregar a mano
          </h3>
        </header>
        <p className="fine">Pega lo que quieras que el asistente sepa: tu extracto de LinkedIn, una charla, una nota de prensa.</p>
        <form className="cred-form" onSubmit={addNote}>
          <div className="field">
            <label htmlFor="note-title">Título</label>
            <input id="note-title" value={note.title} onChange={(e) => setNote({ ...note, title: e.target.value })} placeholder="Extracto de LinkedIn" required />
          </div>
          <div className="field">
            <label htmlFor="note-text">Texto</label>
            <textarea id="note-text" rows={4} value={note.text} onChange={(e) => setNote({ ...note, text: e.target.value })} required />
          </div>
          <div className="field">
            <label htmlFor="note-url">Enlace (opcional)</label>
            <input id="note-url" type="url" value={note.url} onChange={(e) => setNote({ ...note, url: e.target.value })} placeholder="https://" />
          </div>
          <div className="form-actions">
            <button type="submit" className="btn primary">
              <Plus size={14} /> Agregar nota
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

/* ---------------- Plan editorial ---------------- */

export function PlanTab({ toast, persona, setPersona }: Props) {
  const plan = persona.plan;
  const [form, setForm] = useState({
    topics: plan.topics.join("\n"),
    postsPerWeek: plan.postsPerWeek,
    tone: plan.tone,
    audience: plan.audience,
    language: plan.language,
  });
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [count, setCount] = useState(2);
  const [topic, setTopic] = useState("");

  const profileTopics = persona.insights.filter((i) => i.kind === "topic").map((i) => i.text);
  const profileTone = persona.insights.find((i) => i.kind === "tone")?.text ?? "";
  const topicsList = form.topics
    .split("\n")
    .map((t) => t.trim())
    .filter(Boolean);

  async function save(e?: FormEvent) {
    e?.preventDefault();
    setSaving(true);
    try {
      setPersona(
        (
          await personaApi.savePlan({
            topics: topicsList,
            postsPerWeek: Number(form.postsPerWeek) || 0,
            tone: form.tone,
            audience: form.audience,
            language: form.language,
          })
        ).persona,
      );
      toast("Plan guardado", { tone: "ok" });
    } catch (err) {
      toast(errorText(err, "No se pudo guardar"), { tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  async function generate() {
    setGenerating(true);
    try {
      await save();
      const r = await personaApi.generateDrafts(count, topic || undefined);
      toast(
        `${r.created.length} borrador(es) en Hoy, esperando tu aprobación${r.errors.length ? `. ${r.errors.join(" ")}` : ""}`,
        { tone: r.created.length > 0 ? "ok" : "error" },
      );
    } catch (e) {
      toast(errorText(e, "No se pudieron generar borradores"), { tone: "error" });
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="persona">
      <form className="cred-form" onSubmit={save}>
        <div className="field">
          <label htmlFor="plan-topics">Temas (uno por línea)</label>
          <textarea id="plan-topics" rows={5} value={form.topics} onChange={(e) => setForm({ ...form, topics: e.target.value })} placeholder={"Agentes de IA\nHardware abierto"} />
          {profileTopics.length > 0 && (
            <div className="chips">
              {profileTopics
                .filter((t) => !topicsList.some((x) => x.toLowerCase() === t.toLowerCase()))
                .map((t) => (
                  <button type="button" key={t} className="chip" onClick={() => setForm({ ...form, topics: [...topicsList, t].join("\n") })}>
                    <Plus size={12} /> {t}
                  </button>
                ))}
            </div>
          )}
        </div>
        <div className="field">
          <label htmlFor="plan-freq">Publicaciones por semana</label>
          <input id="plan-freq" type="number" min={0} max={14} value={form.postsPerWeek} onChange={(e) => setForm({ ...form, postsPerWeek: Number(e.target.value) })} />
        </div>
        <div className="field">
          <label htmlFor="plan-tone">Tono</label>
          <input id="plan-tone" value={form.tone} onChange={(e) => setForm({ ...form, tone: e.target.value })} placeholder={profileTone || "Cercano, técnico, sin clichés"} />
          {profileTone && !form.tone && (
            <button type="button" className="btn ghost" onClick={() => setForm({ ...form, tone: profileTone })}>
              Usar el tono de mi perfil
            </button>
          )}
        </div>
        <div className="field">
          <label htmlFor="plan-audience">Audiencia</label>
          <input id="plan-audience" value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })} placeholder="Reclutadores de tecnología, comunidad maker" />
        </div>
        <div className="field">
          <label htmlFor="plan-lang">Idioma</label>
          <select id="plan-lang" value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>
            <option value="es">Español</option>
            <option value="en">Inglés</option>
            <option value="pt">Portugués</option>
          </select>
        </div>
        <div className="form-actions">
          <button type="submit" className="btn ghost" disabled={saving}>
            <Save size={14} /> Guardar plan
          </button>
        </div>
      </form>

      <div className="callout panel">
        <div>
          <b>Borradores sugeridos</b>
          <p className="fine">
            El asistente escribe con tu perfil y este plan. Los borradores llegan a <a href="#/hoy">Hoy</a> como pendientes: nada se publica sin que lo apruebes.
          </p>
          <div className="form-actions">
            <label className="fine">
              Cantidad{" "}
              <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="fine">
              Tema{" "}
              <select value={topic} onChange={(e) => setTopic(e.target.value)}>
                <option value="">Variados</option>
                {[...new Set([...topicsList, ...profileTopics])].map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <button className="btn primary" onClick={generate} disabled={generating || (persona.insights.length === 0 && !persona.cv)}>
          <Sparkles size={14} /> {generating ? "Escribiendo…" : "Generar borradores"}
        </button>
      </div>
    </div>
  );
}

/** Carga el perfil formal una vez para las pestañas que lo usan. */
export function usePersona() {
  const [persona, setPersona] = useState<Persona | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError(null);
    personaApi
      .get()
      .then((r) => setPersona(r.persona))
      .catch((e: Error) => setError(e));
  }, [attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { persona, setPersona, error, retry };
}

export function PersonaGate({ children }: { children: (p: Props["persona"], set: Props["setPersona"]) => ReactNode }) {
  const { persona, setPersona, error, retry } = usePersona();
  if (error) return <ErrorNote error={error} onRetry={retry} />;
  if (!persona) return <Loading label="Cargando tu perfil" />;
  return <>{children(persona, setPersona)}</>;
}
