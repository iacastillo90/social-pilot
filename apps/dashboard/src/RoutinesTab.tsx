import { useEffect, useState } from "react";
import { Pencil, Play, Power, Trash2 } from "lucide-react";

import { api, type ProactivitySettings, type Routine, type RoutineRun } from "./api";
import { formatWhen } from "./format";
import { describeCron, REVIEW_EVERY, REVIEW_LOOKAHEAD, RUN_STATUS_LABEL, RUN_STATUS_TONE, RUN_TRIGGER_LABEL } from "./routines";
import { Empty, ErrorNote, Loading, Pill, useLoad, type ToastFn } from "./ui";

/*
 * Organizador > Rutinas: pedidos que el asistente corre solo a una hora fija,
 * las tareas que lanzó en segundo plano y cuándo puede avisar. Ninguna corrida
 * publica ni envía nada: deja su resultado acá y en un aviso.
 */
export function RoutinesTab({ toast }: { toast: ToastFn }) {
  const routines = useLoad(() => api.routines.list(), 15000);
  const runs = useLoad(() => api.routines.runs(), 15000);
  const [editing, setEditing] = useState<{ id: string | null; yaml: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = async () => {
    await Promise.all([routines.reload(), runs.reload()]);
  };
  const run = async (work: () => Promise<unknown>, ok?: string): Promise<boolean> => {
    setBusy(true);
    try {
      await work();
      if (ok) toast(ok);
      await reload();
      return true;
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (routines.loading && !routines.data) return <Loading label="Cargando rutinas" />;
  const list = routines.data?.routines ?? [];

  return (
    <section className="org routines">
      <ErrorNote error={routines.error} onRetry={() => void reload()} />
      <ProactivityPanel toast={toast} />

      <div className="org-group">
        <div className="routines-h">
          <h3>
            Rutinas <span className="muted">{list.length}</span>
          </h3>
          {!editing && (
            <span className="routines-new">
              <button type="button" className="btn sm" onClick={() => setEditing({ id: null, yaml: routines.data?.template ?? "" })}>
                Nueva rutina
              </button>
              {routines.data?.templates?.inbox && (
                <button type="button" className="btn sm ghost" onClick={() => setEditing({ id: null, yaml: routines.data?.templates?.inbox ?? "" })}>
                  Rutina de la bandeja
                </button>
              )}
            </span>
          )}
        </div>
        {routines.data?.errors.map((e) => (
          <div key={e.file} className="load-err" role="alert">
            <span>
              El archivo {e.file} no se pudo leer: {e.error}
            </span>
          </div>
        ))}
        {editing && (
          <RoutineEditor
            initial={editing.yaml}
            isNew={editing.id === null}
            busy={busy}
            onCancel={() => setEditing(null)}
            onSave={async (yaml) => {
              const ok = await run(
                () => (editing.id ? api.routines.update(editing.id, yaml) : api.routines.create(yaml)),
                editing.id ? "Rutina guardada" : "Rutina creada",
              );
              if (ok) setEditing(null);
            }}
          />
        )}
        {list.length === 0 && !editing && (
          <Empty title="Sin rutinas">
            Pedile al asistente “todos los días a las 8 haceme un resumen de mi día”, o creá una con el botón de arriba.
          </Empty>
        )}
        <ul className="org-list routine-list">
          {list.map((r) => (
            <RoutineItem
              key={r.id}
              routine={r}
              busy={busy}
              onRun={() => void run(() => api.routines.run(r.id), `«${r.name}» está corriendo; el resultado aparece acá y en un aviso`)}
              onToggle={() => void run(() => api.routines.setEnabled(r.id, !r.enabled), r.enabled ? "Rutina apagada" : "Rutina encendida")}
              onEdit={() => setEditing({ id: r.id, yaml: r.yaml })}
              onRemove={() => window.confirm(`¿Borrar la rutina “${r.name}”? No se puede deshacer.`) && void run(() => api.routines.remove(r.id), "Rutina borrada")}
            />
          ))}
        </ul>
      </div>

      <div className="org-group">
        <h3>Últimas corridas</h3>
        <ErrorNote error={runs.error} onRetry={() => void runs.reload()} />
        {runs.data?.length === 0 && <p className="muted">Todavía no corrió ninguna rutina ni tarea en segundo plano.</p>}
        <ul className="org-list">
          {runs.data?.map((r) => <RunItem key={r.id} run={r} />)}
        </ul>
      </div>
    </section>
  );
}

function RoutineItem({
  routine: r,
  busy,
  onRun,
  onToggle,
  onEdit,
  onRemove,
}: {
  routine: Routine;
  busy: boolean;
  onRun: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const state = r.running ? <Pill tone="live">Corriendo</Pill> : r.enabled ? <Pill tone="ok">Encendida</Pill> : <Pill>Apagada</Pill>;
  return (
    <li className={`routine${r.enabled ? "" : " off"}`}>
      <div className="org-main">
        <b>{r.name}</b>
        <span className="muted">
          {describeCron(r.schedule)}
          {r.nextRunAt ? ` · próxima ${formatWhen(r.nextRunAt)}` : ""}
          {r.allowWrites ? " · puede anotar" : " · solo lee"}
        </span>
        <p className="routine-prompt">{r.prompt}</p>
        {r.lastRun && <RunSummary run={r.lastRun} />}
      </div>
      <div className="routine-actions">
        {state}
        <button type="button" className="btn ghost sm icon" aria-label="Correr ahora" title="Correr ahora" disabled={busy || r.running} onClick={onRun}>
          <Play size={15} />
        </button>
        <button type="button" className="btn ghost sm icon" aria-label={r.enabled ? "Apagar" : "Encender"} title={r.enabled ? "Apagar" : "Encender"} disabled={busy} onClick={onToggle}>
          <Power size={15} />
        </button>
        <button type="button" className="btn ghost sm icon" aria-label="Editar" title="Editar" disabled={busy} onClick={onEdit}>
          <Pencil size={15} />
        </button>
        <button type="button" className="btn ghost sm icon danger" aria-label="Borrar" title="Borrar" disabled={busy} onClick={onRemove}>
          <Trash2 size={15} />
        </button>
      </div>
    </li>
  );
}

function RunSummary({ run }: { run: RoutineRun }) {
  return (
    <details className="run-summary">
      <summary>
        <Pill tone={RUN_STATUS_TONE[run.status]}>{RUN_STATUS_LABEL[run.status]}</Pill> {formatWhen(run.finishedAt ?? run.startedAt)}
        {run.error ? ` · ${run.error}` : ""}
      </summary>
      {run.output && <pre className="connector-result">{run.output}</pre>}
    </details>
  );
}

function RunItem({ run }: { run: RoutineRun }) {
  return (
    <li>
      <div className="org-main">
        <b>{run.title}</b>
        <span className="muted">
          {run.kind === "background" ? "Tarea en segundo plano" : `Rutina, ${RUN_TRIGGER_LABEL[run.trigger]}`} · {formatWhen(run.startedAt)}
        </span>
        {(run.output || run.error) && <RunSummary run={run} />}
      </div>
      <Pill tone={RUN_STATUS_TONE[run.status]}>{RUN_STATUS_LABEL[run.status]}</Pill>
    </li>
  );
}

function RoutineEditor({
  initial,
  isNew,
  busy,
  onSave,
  onCancel,
}: {
  initial: string;
  isNew: boolean;
  busy: boolean;
  onSave: (yaml: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [yaml, setYaml] = useState(initial);
  return (
    <form
      className="panel routine-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(yaml);
      }}
    >
      <label htmlFor="routine-yaml">{isNew ? "Nueva rutina (YAML)" : "Rutina (YAML)"}</label>
      <textarea id="routine-yaml" spellCheck={false} rows={14} value={yaml} maxLength={16000} onChange={(e) => setYaml(e.target.value)} />
      <p className="muted">
        <code>schedule</code> es un cron de cinco campos en tu hora: <code>0 8 * * 1-5</code> corre de lunes a viernes a las 8:00. Con{" "}
        <code>allowWrites: false</code> la rutina solo lee.
      </p>
      <div className="row">
        <button className="btn primary" disabled={busy || !yaml.trim()}>
          {isNew ? "Crear rutina" : "Guardar rutina"}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

function ProactivityPanel({ toast }: { toast: ToastFn }) {
  const [settings, setSettings] = useState<ProactivitySettings | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(null);
    api.proactivity
      .get()
      .then(setSettings)
      .catch((e: Error) => setError(e));
  }, [attempt]);

  if (error) return <ErrorNote error={error} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!settings) return null;
  const quiet = settings.quietHours;
  const review = settings.review;

  return (
    <form
      className="panel proactivity"
      aria-label="Cuándo puede avisarte"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        api.proactivity
          .set(settings)
          .then((saved) => {
            setSettings(saved);
            toast("Guardado");
          })
          .catch((err: Error) => toast(err.message, { tone: "error" }))
          .finally(() => setBusy(false));
      }}
    >
      <fieldset>
        <legend>Horas de silencio</legend>
        <label className="check">
          <input
            type="checkbox"
            checked={quiet !== null}
            onChange={(e) => setSettings({ ...settings, quietHours: e.target.checked ? { start: "22:00", end: "08:00" } : null })}
          />
          No avisar de noche
        </label>
        {quiet && (
          <span className="row">
            <label>
              De <input type="time" aria-label="Desde" value={quiet.start} onChange={(e) => setSettings({ ...settings, quietHours: { ...quiet, start: e.target.value } })} />
            </label>
            <label>
              a <input type="time" aria-label="Hasta" value={quiet.end} onChange={(e) => setSettings({ ...settings, quietHours: { ...quiet, end: e.target.value } })} />
            </label>
          </span>
        )}
        <p className="muted">Lo que llega en ese horario se guarda y te lo digo cuando termina.</p>
      </fieldset>
      <fieldset>
        <legend>Revisión periódica</legend>
        <label className="check">
          <input type="checkbox" checked={review.enabled} onChange={(e) => setSettings({ ...settings, review: { ...review, enabled: e.target.checked } })} />
          Avisarme de tareas vencidas y eventos que empiezan pronto
        </label>
        {review.enabled && (
          <span className="row">
            <label>
              Cada{" "}
              <select aria-label="Cada cuánto revisar" value={review.everyMinutes} onChange={(e) => setSettings({ ...settings, review: { ...review, everyMinutes: Number(e.target.value) } })}>
                {withValue(REVIEW_EVERY, review.everyMinutes).map((m) => (
                  <option key={m} value={m}>
                    {minutesLabel(m)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              con{" "}
              <select aria-label="Cuánto antes avisar" value={review.lookaheadMinutes} onChange={(e) => setSettings({ ...settings, review: { ...review, lookaheadMinutes: Number(e.target.value) } })}>
                {withValue(REVIEW_LOOKAHEAD, review.lookaheadMinutes).map((m) => (
                  <option key={m} value={m}>
                    {minutesLabel(m)}
                  </option>
                ))}
              </select>{" "}
              de anticipación
            </label>
          </span>
        )}
      </fieldset>
      <button className="btn primary sm" disabled={busy}>
        Guardar avisos
      </button>
    </form>
  );
}

function withValue(options: number[], value: number): number[] {
  return options.includes(value) ? options : [...options, value].sort((a, b) => a - b);
}

function minutesLabel(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? "1 hora" : `${minutes / 60} horas`;
  return `${minutes} minutos`;
}
