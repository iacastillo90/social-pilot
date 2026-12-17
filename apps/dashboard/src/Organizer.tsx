import { useState, type FormEvent, type ReactNode } from "react";
import { BellRing, Check, Circle, Pencil, Trash2, X } from "lucide-react";

import {
  api,
  type MemoryBlockId,
  type MemoryHit,
  type PlannerEvent,
  type PlannerMemory,
  type PlannerNote,
  type PlannerReminder,
  type PlannerTask,
} from "./api";
import { formatDay, formatWhen } from "./format";
import { BLOCK_LABEL, eventTime, groupEventsByDay, groupJournal, groupTasks, highlightParts, hitSource, MEMORY_BLOCK_MAX, PRIORITY_LABEL, REPEAT_LABEL } from "./organizer";
import { RoutinesTab } from "./RoutinesTab";
import { Empty, ErrorNote, Loading, PageHeader, Pill, useLoad, type ToastFn } from "./ui";

/*
 * Organizador: lo mismo que el asistente maneja por chat o por voz (tareas,
 * recordatorios, agenda, notas, memoria y rutinas), visible y editable a mano.
 * Son datos de la persona: se guardan al instante, sin pasar por la cola.
 */

const TABS = [
  ["tareas", "Tareas"],
  ["recordatorios", "Recordatorios"],
  ["agenda", "Agenda"],
  ["notas", "Notas"],
  ["memoria", "Memoria"],
  ["rutinas", "Rutinas"],
] as const;
type Tab = (typeof TABS)[number][0];

type Props = { tab: string; toast: ToastFn };

export function OrganizerView({ tab, toast }: Props) {
  const current: Tab = (TABS.find(([id]) => id === tab)?.[0] ?? "tareas") as Tab;
  return (
    <div className="page narrow">
      <PageHeader title="Organizador" lede="Lo que el asistente anota por vos, por chat o por voz. Podés cambiarlo acá." />
      <nav className="tabs scroll-x" aria-label="Secciones del organizador">
        {TABS.map(([id, label]) => (
          <a key={id} href={`#/organizador/${id}`} className={current === id ? "on" : ""} aria-current={current === id ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {current === "tareas" && <TasksTab toast={toast} />}
      {current === "recordatorios" && <RemindersTab toast={toast} />}
      {current === "agenda" && <AgendaTab toast={toast} />}
      {current === "notas" && <NotesTab toast={toast} />}
      {current === "memoria" && <MemoryTab toast={toast} />}
      {current === "rutinas" && <RoutinesTab toast={toast} />}
    </div>
  );
}

/** Corre una acción y avisa si falla; devuelve true si salió bien. */
function useRun(toast: ToastFn, reload: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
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
  return { busy, run };
}

function AddForm({ onSubmit, busy, children, label = "Agregar" }: { onSubmit: () => Promise<boolean>; busy: boolean; children: ReactNode; label?: string }) {
  return (
    <form
      className="panel org-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void onSubmit();
      }}
    >
      {children}
      <button className="btn primary" disabled={busy}>
        {label}
      </button>
    </form>
  );
}

function IconButton({ label, onClick, children, danger }: { label: string; onClick: () => void; children: ReactNode; danger?: boolean }) {
  return (
    <button type="button" className={`btn ghost sm icon ${danger ? "danger" : ""}`} aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

function confirmDelete(what: string): boolean {
  return window.confirm(`¿Borrar ${what}? No se puede deshacer.`);
}

/* ---------- Tareas ---------- */

function TasksTab({ toast }: { toast: ToastFn }) {
  const { data, error, loading, reload } = useLoad(() => api.planner.list("tasks"), 20000);
  const { busy, run } = useRun(toast, reload);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState<PlannerTask["priority"]>("normal");

  if (loading && !data) return <Loading label="Cargando tareas" />;
  const groups = groupTasks(data ?? []);
  return (
    <section className="org">
      <ErrorNote error={error} onRetry={() => void reload()} />
      <AddForm
        busy={busy}
        onSubmit={async () => {
          if (!title.trim()) return false;
          const ok = await run(() => api.planner.create("tasks", { title, ...(due ? { due } : {}), priority }), "Tarea agregada");
          if (ok) {
            setTitle("");
            setDue("");
            setPriority("normal");
          }
          return ok;
        }}
      >
        <input aria-label="Nueva tarea" placeholder="Nueva tarea" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <input aria-label="Para cuándo" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        <select aria-label="Prioridad" value={priority} onChange={(e) => setPriority(e.target.value as PlannerTask["priority"])}>
          {Object.entries(PRIORITY_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </AddForm>
      {groups.length === 0 && <Empty title="Sin tareas">Pedile al asistente “anotá que tengo que pagar la luz el viernes” o agregá una acá.</Empty>}
      {groups.map((group) => (
        <div key={group.id} className="org-group">
          <h3>
            {group.label} <span className="muted">{group.tasks.length}</span>
          </h3>
          <ul className="org-list">
            {group.tasks.map((t) => (
              <li key={t.id} className={t.status === "done" ? "done" : ""}>
                <button
                  type="button"
                  className="org-check"
                  aria-label={t.status === "done" ? "Marcar como pendiente" : "Marcar como hecha"}
                  onClick={() => void run(() => api.planner.update("tasks", t.id, { status: t.status === "done" ? "open" : "done" }))}
                >
                  {t.status === "done" ? <Check size={15} /> : <Circle size={15} />}
                </button>
                <div className="org-main">
                  <b>{t.title}</b>
                  <span className="muted">
                    {[t.due ? formatWhen(t.due) : "", t.notes ?? ""].filter(Boolean).join(" · ")}
                  </span>
                </div>
                {t.priority === "high" && t.status === "open" && <Pill tone="warn">Alta</Pill>}
                <IconButton label="Borrar tarea" danger onClick={() => confirmDelete(`“${t.title}”`) && void run(() => api.planner.remove("tasks", t.id), "Tarea borrada")}>
                  <Trash2 size={15} />
                </IconButton>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/* ---------- Recordatorios ---------- */

function RemindersTab({ toast }: { toast: ToastFn }) {
  const { data, error, loading, reload } = useLoad(() => api.planner.list("reminders"), 20000);
  const { busy, run } = useRun(toast, reload);
  const [text, setText] = useState("");
  const [at, setAt] = useState("");
  const [repeat, setRepeat] = useState<PlannerReminder["repeat"]>("none");

  if (loading && !data) return <Loading label="Cargando recordatorios" />;
  const scheduled = (data ?? []).filter((r) => r.status === "scheduled").sort((a, b) => a.at.localeCompare(b.at));
  const past = (data ?? []).filter((r) => r.status !== "scheduled").slice(0, 20);
  return (
    <section className="org">
      <ErrorNote error={error} onRetry={() => void reload()} />
      <AddForm
        busy={busy}
        onSubmit={async () => {
          if (!text.trim() || !at) return false;
          const ok = await run(() => api.planner.create("reminders", { text, at, repeat }), "Recordatorio programado");
          if (ok) {
            setText("");
            setAt("");
            setRepeat("none");
          }
          return ok;
        }}
      >
        <input aria-label="Qué recordar" placeholder="Qué recordar" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
        <input aria-label="Cuándo" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        <select aria-label="Repetir" value={repeat} onChange={(e) => setRepeat(e.target.value as PlannerReminder["repeat"])}>
          {Object.entries(REPEAT_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </AddForm>
      <p className="fine muted">Cuando vence, te aviso acá y lo digo en voz alta en el dispositivo de voz si está conectado.</p>
      {scheduled.length === 0 && <Empty title="Sin recordatorios">Probá “recordame llamar a mamá mañana a las 19”.</Empty>}
      <ul className="org-list">
        {scheduled.map((r) => (
          <li key={r.id}>
            <BellRing size={15} className="org-ico" />
            <div className="org-main">
              <b>{r.text}</b>
              <span className="muted">
                {formatWhen(r.at)}
                {r.repeat !== "none" ? ` · ${REPEAT_LABEL[r.repeat]}` : ""}
              </span>
            </div>
            <IconButton label="Cancelar recordatorio" onClick={() => void run(() => api.planner.update("reminders", r.id, { status: "cancelled" }), "Recordatorio cancelado")}>
              <X size={15} />
            </IconButton>
          </li>
        ))}
      </ul>
      {past.length > 0 && (
        <details className="org-past">
          <summary>Anteriores ({past.length})</summary>
          <ul className="org-list">
            {past.map((r) => (
              <li key={r.id} className="done">
                <div className="org-main">
                  <b>{r.text}</b>
                  <span className="muted">{r.status === "cancelled" ? "Cancelado" : `Avisado ${formatWhen(r.lastFiredAt ?? r.at)}`}</span>
                </div>
                <IconButton label="Borrar recordatorio" danger onClick={() => void run(() => api.planner.remove("reminders", r.id))}>
                  <Trash2 size={15} />
                </IconButton>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/* ---------- Agenda ---------- */

function AgendaTab({ toast }: { toast: ToastFn }) {
  const [from] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  });
  const { data, error, loading, reload } = useLoad(() => api.planner.list("events", `?from=${encodeURIComponent(from)}`), 30000);
  const { busy, run } = useRun(toast, reload);
  const [title, setTitle] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [location, setLocation] = useState("");

  if (loading && !data) return <Loading label="Cargando la agenda" />;
  const days = groupEventsByDay(data ?? []);
  return (
    <section className="org">
      <ErrorNote error={error} onRetry={() => void reload()} />
      <AddForm
        busy={busy}
        onSubmit={async () => {
          if (!title.trim() || !start) return false;
          let conflicts: PlannerEvent[] = [];
          const ok = await run(async () => {
            const created = (await api.planner.create("events", { title, start, ...(end ? { end } : {}), ...(location ? { location } : {}) })) as PlannerEvent & {
              conflicts?: PlannerEvent[];
            };
            conflicts = created.conflicts ?? [];
          });
          if (ok) {
            toast(conflicts.length ? `Agendado, pero se superpone con “${conflicts[0]!.title}”` : "Evento agendado", conflicts.length ? { tone: "error", ms: 6000 } : {});
            setTitle("");
            setStart("");
            setEnd("");
            setLocation("");
          }
          return ok;
        }}
      >
        <input aria-label="Evento" placeholder="Evento" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <input aria-label="Empieza" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        <input aria-label="Termina" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        <input aria-label="Lugar" placeholder="Lugar (opcional)" value={location} maxLength={300} onChange={(e) => setLocation(e.target.value)} />
      </AddForm>
      {days.length === 0 && <Empty title="Agenda libre">No hay eventos desde hoy. El asistente avisa si algo nuevo se superpone.</Empty>}
      {days.map(({ day, events }) => (
        <div key={day} className="org-group">
          <h3>{formatDay(day)}</h3>
          <ul className="org-list">
            {events.map((e) => (
              <li key={e.id}>
                <span className="org-time">{eventTime(e)}</span>
                <div className="org-main">
                  <b>{e.title}</b>
                  {(e.location || e.notes) && <span className="muted">{[e.location, e.notes].filter(Boolean).join(" · ")}</span>}
                </div>
                <IconButton label="Borrar evento" danger onClick={() => confirmDelete(`“${e.title}”`) && void run(() => api.planner.remove("events", e.id), "Evento borrado")}>
                  <Trash2 size={15} />
                </IconButton>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/* ---------- Notas ---------- */

function NotesTab({ toast }: { toast: ToastFn }) {
  const [query, setQuery] = useState("");
  const { data, error, loading, reload } = useLoad(() => api.planner.list("notes", query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ""), 30000);
  const { busy, run } = useRun(toast, reload);
  const [editing, setEditing] = useState<PlannerNote | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  const reset = () => {
    setEditing(null);
    setTitle("");
    setBody("");
  };

  return (
    <section className="org">
      <ErrorNote error={error} onRetry={() => void reload()} />
      <AddForm
        busy={busy}
        label={editing ? "Guardar" : "Agregar"}
        onSubmit={async () => {
          if (!title.trim()) return false;
          const ok = await run(
            () => (editing ? api.planner.update("notes", editing.id, { title, body }) : api.planner.create("notes", { title, body })),
            editing ? "Nota guardada" : "Nota agregada",
          );
          if (ok) reset();
          return ok;
        }}
      >
        <input aria-label="Título" placeholder="Título" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <textarea aria-label="Texto" placeholder="Texto" rows={3} value={body} maxLength={20000} onChange={(e) => setBody(e.target.value)} />
        {editing && (
          <button type="button" className="btn ghost" onClick={reset}>
            Cancelar
          </button>
        )}
      </AddForm>
      <input
        className="org-search"
        type="search"
        aria-label="Buscar en las notas"
        placeholder="Buscar en las notas"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void reload()}
        onBlur={() => void reload()}
      />
      {loading && !data && <Loading label="Cargando notas" />}
      {data && data.length === 0 && <Empty title={query ? "Nada coincide" : "Sin notas"}>Pedile al asistente “guardá una nota con la receta”.</Empty>}
      <ul className="org-list notes">
        {(data ?? []).map((n) => (
          <li key={n.id}>
            <div className="org-main">
              <b>{n.title}</b>
              {n.body && <p className="org-body">{n.body}</p>}
            </div>
            <IconButton
              label="Editar nota"
              onClick={() => {
                setEditing(n);
                setTitle(n.title);
                setBody(n.body ?? "");
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            >
              <Pencil size={15} />
            </IconButton>
            <IconButton label="Borrar nota" danger onClick={() => confirmDelete(`la nota “${n.title}”`) && void run(() => api.planner.remove("notes", n.id), "Nota borrada")}>
              <Trash2 size={15} />
            </IconButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---------- Memoria ---------- */

function MemoryTab({ toast }: { toast: ToastFn }) {
  return (
    <section className="org">
      <p className="fine muted">
        Lo que el asistente sabe de vos y usa en cada respuesta, por chat y por voz. Nunca guarda claves ni datos de tarjetas.
      </p>
      <MemorySearch />
      <CoreBlocks toast={toast} />
      <FactsList toast={toast} />
      <JournalList toast={toast} />
    </section>
  );
}

function MemorySearch() {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<MemoryHit[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const search = async () => {
    if (!query.trim()) return setHits(null);
    try {
      setHits(await api.memory.search(query.trim()));
      setError(null);
    } catch (e) {
      setError(e as Error);
    }
  };
  return (
    <div className="org-group">
      <input
        className="org-search"
        type="search"
        aria-label="Buscar en todo lo que recuerda"
        placeholder="Buscar en recuerdos, notas, registro y conversaciones"
        value={query}
        maxLength={300}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void search()}
      />
      <ErrorNote error={error} onRetry={() => void search()} />
      {hits && hits.length === 0 && <Empty title="Nada coincide">Probá con otras palabras.</Empty>}
      {hits && hits.length > 0 && (
        <ul className="org-list">
          {hits.map((hit) => (
            <li key={`${hit.kind}:${hit.ref}`}>
              <div className="org-main">
                <span className="org-excerpt">
                  {highlightParts(hit.excerpt).map((part, i) => (part.match ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}
                </span>
                <span className="muted">{hitSource(hit)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CoreBlocks({ toast }: { toast: ToastFn }) {
  const { data, error, loading, reload } = useLoad(() => api.memory.blocks(), 60000);
  const { busy, run } = useRun(toast, reload);
  const [drafts, setDrafts] = useState<Partial<Record<MemoryBlockId, string>>>({});

  if (loading && !data) return <Loading label="Cargando la memoria central" />;
  return (
    <div className="org-group">
      <h3>Memoria central</h3>
      <p className="fine muted">Siempre a mano para el asistente. Él suma líneas cuando aprende algo; podés corregirlo acá.</p>
      <ErrorNote error={error} onRetry={() => void reload()} />
      {(data ?? []).map((block) => {
        const draft = drafts[block.id];
        const value = draft ?? block.text;
        return (
          <form
            key={block.id}
            className="panel org-form org-block"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              void run(() => api.memory.setBlock(block.id, value), "Memoria central guardada").then((ok) => {
                if (ok) setDrafts((d) => ({ ...d, [block.id]: undefined }));
              });
            }}
          >
            <label className="org-block-title" htmlFor={`block-${block.id}`}>
              {BLOCK_LABEL[block.id].title}
              <span className="muted">
                {value.length}/{MEMORY_BLOCK_MAX}
              </span>
            </label>
            <textarea
              id={`block-${block.id}`}
              rows={3}
              placeholder={BLOCK_LABEL[block.id].hint}
              value={value}
              maxLength={MEMORY_BLOCK_MAX}
              onChange={(e) => setDrafts((d) => ({ ...d, [block.id]: e.target.value }))}
            />
            <button className="btn primary" disabled={busy || draft === undefined || draft === block.text}>
              Guardar
            </button>
          </form>
        );
      })}
    </div>
  );
}

function FactsList({ toast }: { toast: ToastFn }) {
  const { data, error, loading, reload } = useLoad(() => api.planner.list("memory"), 30000);
  const { busy, run } = useRun(toast, reload);
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<PlannerMemory | null>(null);

  if (loading && !data) return <Loading label="Cargando los recuerdos" />;
  return (
    <div className="org-group">
      <h3>Recuerdos</h3>
      <ErrorNote error={error} onRetry={() => void reload()} />
      <AddForm
        busy={busy}
        label={editing ? "Guardar" : "Agregar"}
        onSubmit={async () => {
          if (!text.trim()) return false;
          const ok = await run(
            () => (editing ? api.planner.update("memory", editing.id, { text }) : api.planner.create("memory", { text })),
            editing ? "Recuerdo actualizado" : "Recuerdo guardado",
          );
          if (ok) {
            setText("");
            setEditing(null);
          }
          return ok;
        }}
      >
        <input aria-label="Algo para recordar" placeholder="Algo para recordar" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
        {editing && (
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setEditing(null);
              setText("");
            }}
          >
            Cancelar
          </button>
        )}
      </AddForm>
      {(data ?? []).length === 0 && <Empty title="Sin recuerdos">Todavía no le pediste al asistente que recuerde nada.</Empty>}
      <ul className="org-list">
        {(data ?? []).map((m) => (
          <li key={m.id}>
            <div className="org-main">
              <b>{m.text}</b>
              <span className="muted">
                {m.status === "inferred" ? <Pill tone="warn">Inferido</Pill> : null} {m.source === "assistant" ? "Lo guardó el asistente" : "Lo escribiste vos"}
              </span>
            </div>
            {m.status === "inferred" && (
              <IconButton label="Confirmar recuerdo" onClick={() => void run(() => api.memory.confirm(m.id), "Recuerdo confirmado")}>
                <Check size={15} />
              </IconButton>
            )}
            <IconButton
              label="Editar recuerdo"
              onClick={() => {
                setEditing(m);
                setText(m.text);
              }}
            >
              <Pencil size={15} />
            </IconButton>
            <IconButton label="Olvidar" danger onClick={() => void run(() => api.planner.remove("memory", m.id), "Olvidado")}>
              <Trash2 size={15} />
            </IconButton>
          </li>
        ))}
      </ul>
    </div>
  );
}

function JournalList({ toast }: { toast: ToastFn }) {
  const { data, error, loading, reload } = useLoad(() => api.memory.journal(), 30000);
  const { busy, run } = useRun(toast, reload);
  const [text, setText] = useState("");

  if (loading && !data) return <Loading label="Cargando el registro" />;
  return (
    <div className="org-group">
      <h3>Registro de la semana</h3>
      <ErrorNote error={error} onRetry={() => void reload()} />
      <AddForm
        busy={busy}
        onSubmit={async () => {
          if (!text.trim()) return false;
          const ok = await run(() => api.memory.addJournal(text), "Anotado en el registro");
          if (ok) setText("");
          return ok;
        }}
      >
        <input aria-label="Algo que pasó hoy" placeholder="Algo que se decidió o se hizo hoy" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
      </AddForm>
      {(data ?? []).length === 0 && <Empty title="Registro vacío">El asistente anota acá lo que se decide o se hace cada día.</Empty>}
      {groupJournal(data ?? []).map((group) => (
        <div key={group.day}>
          <h3>{formatDay(group.day)}</h3>
          <ul className="org-list">
            {group.entries.map((entry) => (
              <li key={entry.id}>
                <div className="org-main">
                  <b>{entry.text}</b>
                  <span className="muted">{entry.source === "assistant" ? "Lo anotó el asistente" : "Lo anotaste vos"}</span>
                </div>
                <IconButton label="Borrar del registro" danger onClick={() => void run(() => api.memory.removeJournal(entry.id), "Borrado del registro")}>
                  <Trash2 size={15} />
                </IconButton>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
