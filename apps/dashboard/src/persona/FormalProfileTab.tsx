import { useState, type FormEvent } from "react";
import { ExternalLink, PenLine, Plus, Save, Sparkles, Trash2, X } from "lucide-react";
import { personaApi, type Insight, type InsightKind } from "../api";
import { Empty, Pill } from "../ui";
import { CHIP_KINDS, KIND_LABEL, KIND_ORDER, type Props, errorText, sourceName, when } from "./common";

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
