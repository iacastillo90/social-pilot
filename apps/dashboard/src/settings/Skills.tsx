import { useEffect, useState } from "react";
import { Copy, Pencil, Power, Trash2 } from "lucide-react";

import { api, type Skill, type SkillsState } from "../api";
import { Empty, ErrorNote, Loading, Pill } from "../ui";

/*
 * Ajustes > Habilidades: guías en Markdown que el asistente lee cuando un
 * pedido encaja con su descripción (por ejemplo, cómo escribir un post de
 * LinkedIn). Las incluidas se apagan o se reemplazan con una versión propia; el
 * asistente no puede crearlas ni cambiarlas, solo leerlas.
 */
export function SkillsTab({ toast }: { toast: (t: string) => void }) {
  const [state, setState] = useState<SkillsState | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ name: string | null; markdown: string } | null>(null);

  useEffect(() => {
    setError(null);
    api.skills
      .list()
      .then(setState)
      .catch((e: Error) => setError(e));
  }, [attempt]);

  const reload = () => setAttempt((n) => n + 1);
  const run = async (work: () => Promise<unknown>, ok: string): Promise<boolean> => {
    setBusy(true);
    try {
      await work();
      toast(ok);
      reload();
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const skills = state?.skills ?? [];
  return (
    <section className="settings-block skills">
      <div className="sec-h">
        <h2>Habilidades</h2>
        <p className="muted">
          Guías que el asistente lee cuando un pedido encaja con su descripción, por chat, voz o Telegram. Son instrucciones que va a seguir: escribilas vos y no
          pegues texto de fuentes que no conocés.
        </p>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {!state && !error && <Loading label="Cargando habilidades" />}
      {state && (
        <>
          <div className="routines-h">
            <h3>
              Habilidades <span className="muted">{skills.filter((s) => s.enabled).length} encendidas</span>
            </h3>
            {!editing && (
              <button type="button" className="btn sm" onClick={() => setEditing({ name: null, markdown: state.template })}>
                Nueva habilidad
              </button>
            )}
          </div>
          {state.errors.map((e) => (
            <div key={e.file} className="load-err" role="alert">
              <span>
                El archivo {e.file} no se pudo leer: {e.error}
              </span>
            </div>
          ))}
          {editing && (
            <SkillEditor
              initial={editing.markdown}
              isNew={editing.name === null}
              busy={busy}
              onCancel={() => setEditing(null)}
              onSave={async (markdown) => {
                const name = editing.name;
                const ok = await run(() => (name ? api.skills.update(name, markdown) : api.skills.create(markdown)), name ? "Habilidad guardada" : "Habilidad creada");
                if (ok) setEditing(null);
              }}
            />
          )}
          {skills.length === 0 && !editing && <Empty title="Sin habilidades">Creá una con el botón de arriba.</Empty>}
          <ul className="org-list routine-list">
            {skills.map((s) => (
              <SkillItem
                key={s.name}
                skill={s}
                busy={busy}
                onToggle={() => void run(() => api.skills.setEnabled(s.name, !s.enabled), s.enabled ? "Habilidad apagada" : "Habilidad encendida")}
                onEdit={() => setEditing({ name: s.name, markdown: s.markdown })}
                onRemove={() =>
                  window.confirm(
                    s.overridesBuiltin
                      ? `¿Borrar tu versión de “${s.name}”? Vuelve la que viene incluida.`
                      : `¿Borrar la habilidad “${s.name}”? No se puede deshacer.`,
                  ) && void run(() => api.skills.remove(s.name), s.overridesBuiltin ? "Volvió la versión incluida" : "Habilidad borrada")
                }
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function SkillItem({ skill: s, busy, onToggle, onEdit, onRemove }: { skill: Skill; busy: boolean; onToggle: () => void; onEdit: () => void; onRemove: () => void }) {
  const builtin = s.source === "builtin";
  return (
    <li className={`routine${s.enabled ? "" : " off"}`}>
      <div className="org-main">
        <b>{s.name}</b>
        <span className="muted">{builtin ? "Incluida" : s.overridesBuiltin ? "Tu versión de una incluida" : "Propia"}</span>
        <p className="routine-prompt">{s.description}</p>
      </div>
      <div className="routine-actions">
        {s.enabled ? <Pill tone="ok">Encendida</Pill> : <Pill>Apagada</Pill>}
        <button type="button" className="btn ghost sm icon" aria-label={s.enabled ? "Apagar" : "Encender"} title={s.enabled ? "Apagar" : "Encender"} disabled={busy} onClick={onToggle}>
          <Power size={15} />
        </button>
        <button
          type="button"
          className="btn ghost sm icon"
          aria-label={builtin ? "Copiar y editar" : "Editar"}
          title={builtin ? "Copiar y editar" : "Editar"}
          disabled={busy}
          onClick={onEdit}
        >
          {builtin ? <Copy size={15} /> : <Pencil size={15} />}
        </button>
        {!builtin && (
          <button type="button" className="btn ghost sm icon danger" aria-label="Borrar" title="Borrar" disabled={busy} onClick={onRemove}>
            <Trash2 size={15} />
          </button>
        )}
      </div>
    </li>
  );
}

function SkillEditor({
  initial,
  isNew,
  busy,
  onSave,
  onCancel,
}: {
  initial: string;
  isNew: boolean;
  busy: boolean;
  onSave: (markdown: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [markdown, setMarkdown] = useState(initial);
  return (
    <form
      className="panel routine-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(markdown);
      }}
    >
      <label htmlFor="skill-markdown">{isNew ? "Nueva habilidad (Markdown)" : "Habilidad (Markdown)"}</label>
      <textarea id="skill-markdown" spellCheck={false} rows={16} value={markdown} maxLength={16000} onChange={(e) => setMarkdown(e.target.value)} />
      <p className="muted">
        Arriba, entre <code>---</code>, van <code>name</code> (minúsculas y guiones) y <code>description</code>: el asistente elige la habilidad por esa frase. Debajo,
        los pasos. Una habilidad no le da permisos nuevos: publicar o enviar sigue pasando por tu aprobación.
      </p>
      <div className="row">
        <button className="btn primary" disabled={busy || !markdown.trim()}>
          {isNew ? "Crear habilidad" : "Guardar habilidad"}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
