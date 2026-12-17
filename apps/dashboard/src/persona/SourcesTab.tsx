import { useState, type FormEvent, type ReactNode } from "react";
import { ExternalLink, Globe, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { personaApi, type Finding, type FindingSource } from "../api";
import { Pill } from "../ui";
import { type Props, SOURCE_LABEL, errorText, when } from "./common";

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
