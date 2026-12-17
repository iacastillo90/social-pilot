import { useEffect, useState } from "react";
import { ErrorNote, Loading } from "../ui";
import { api, type AssistantTool, type ToolDecision } from "../api";
import { DECISION_LABEL, policyOverrides } from "../organizer";

/**
 * Qué puede hacer el asistente sin preguntar. Lo que publica o envía siempre
 * pasa además por la cola: aunque diga "Sin preguntar", solo crea el borrador.
 */
export function ToolPolicySection({ toast }: { toast: (t: string) => void }) {
  const [tools, setTools] = useState<AssistantTool[] | null>(null);
  const [chosen, setChosen] = useState<Record<string, ToolDecision>>({});
  const [error, setError] = useState<Error | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(null);
    api.chat
      .tools()
      .then((list) => {
        setTools(list);
        setChosen(Object.fromEntries(list.map((t) => [t.name, t.decision])));
      })
      .catch((e: Error) => setError(e));
  }, [attempt]);

  if (error) {
    return (
      <section className="settings-block">
        <div className="sec-h">
          <h2>Permisos de las herramientas</h2>
        </div>
        <ErrorNote error={error} onRetry={() => setAttempt((n) => n + 1)} />
      </section>
    );
  }
  if (!tools) return <Loading label="Cargando las herramientas" />;

  const dirty = tools.some((t) => chosen[t.name] !== t.decision);
  return (
    <section className="settings-block">
      <div className="sec-h">
        <h2>Permisos de las herramientas</h2>
        <p className="muted">
          Qué puede hacer el asistente sin preguntarte. Publicar o enviar algo siempre queda además esperando tu aprobación en Hoy.
        </p>
      </div>
      <div className="panel">
        <div className="table-wrap">
          <table className="table policy">
            <thead>
              <tr>
                <th scope="col">Herramienta</th>
                <th scope="col">Permiso</th>
              </tr>
            </thead>
            <tbody>
              {tools.map((t) => (
                <tr key={t.name}>
                  <td>
                    <code>{t.name}</code>
                    <small className="muted policy-desc">{t.description}</small>
                  </td>
                  <td>
                    <select
                      aria-label={`Permiso de ${t.name}`}
                      value={chosen[t.name] ?? t.decision}
                      onChange={(e) => setChosen({ ...chosen, [t.name]: e.target.value as ToolDecision })}
                    >
                      {(Object.keys(DECISION_LABEL) as ToolDecision[]).map((d) => (
                        <option key={d} value={d}>
                          {DECISION_LABEL[d]}
                          {t.defaultDecision === d ? " (recomendado)" : ""}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="policy-actions">
          <button
            type="button"
            className="btn ghost"
            disabled={saving}
            onClick={() => setChosen(Object.fromEntries(tools.map((t) => [t.name, t.defaultDecision ?? t.decision])))}
          >
            Volver a lo recomendado
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!dirty || saving}
            onClick={() => {
              setSaving(true);
              api.policy
                .set(policyOverrides(tools, chosen))
                .then(() => {
                  toast("Permisos guardados");
                  setAttempt((n) => n + 1);
                })
                .catch((e: Error) => toast(e.message))
                .finally(() => setSaving(false));
            }}
          >
            Guardar permisos
          </button>
        </div>
      </div>
    </section>
  );
}
