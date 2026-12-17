import { useState, type FormEvent } from "react";
import { Plus, Save, Sparkles } from "lucide-react";
import { personaApi } from "../api";
import { type Props, errorText } from "./common";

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
