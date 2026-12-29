import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PenLine } from "lucide-react";
import { api, getName, type Action, type AppConfig, type Draft, type SocialNetwork } from "./api";
import { NETWORK_LABEL, networkOf } from "./networks";
import { Empty, ErrorNote, Loading, formatWhen, useLoad, type ToastFn } from "./ui";
import { ConnectorItem } from "./hoy/ConnectorItem";
import { ProfileItem, ReplyItem, WhatsAppItem } from "./hoy/DraftItems";
import { GUIDE_KEY, Guide, guideSteps, readGuideHidden } from "./hoy/Guide";
import { NewDraft } from "./hoy/NewDraft";
import { PostItem } from "./hoy/PostItem";
import { type Decision, type Filter, type Item, UNDO_MS, greeting, plural } from "./hoy/common";

/*
 * Hoy: una sola bandeja con todo lo que espera una decisión del cliente.
 * Publicaciones para aprobar, respuestas para copiar y cambios de perfil para
 * aplicar a mano. Las decisiones se confirman después de 5 s, con Deshacer.
 */

/* ================= vista ================= */

export function HoyView({ config, onChanged, toast }: { config: AppConfig | null; onChanged: () => void; toast: ToastFn }) {
  const actions = useLoad(api.actions);
  const drafts = useLoad(() => api.drafts());
  const [filter, setFilter] = useState<Filter>("todo");
  const [network, setNetwork] = useState<SocialNetwork | "todas">("todas");
  const [writing, setWriting] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [guideHidden, setGuideHidden] = useState(readGuideHidden);
  const timers = useRef(new Map<string, { timer: number; commit: () => Promise<void> }>());
  const name = getName();

  const reload = useCallback(() => {
    void actions.reload();
    void drafts.reload();
    onChanged();
  }, [actions, drafts, onChanged]);

  // Si se sale de Hoy con una decisión en espera, se confirma: era la intención.
  useEffect(() => {
    const pendingTimers = timers.current;
    return () => {
      for (const { timer, commit } of pendingTimers.values()) {
        window.clearTimeout(timer);
        void commit();
      }
      pendingTimers.clear();
    };
  }, []);

  const items = useMemo<Item[]>(() => {
    const list: Item[] = [];
    for (const a of actions.data ?? []) {
      const waiting = a.status === "pending" || (a.status === "approved" && !a.scheduledFor && !a.executeRequestedAt);
      if (!waiting) continue;
      if (a.type === "publish_post" || a.type === "send_message") list.push({ key: `a:${a.id}`, kind: "post", at: a.createdAt, action: a });
      if (a.type === "connector_call") list.push({ key: `a:${a.id}`, kind: "connector", at: a.createdAt, action: a });
    }
    for (const d of drafts.data ?? []) {
      if (d.doneAt) continue;
      if (d.kind === "message_reply") list.push({ key: `d:${d.id}`, kind: "reply", at: d.createdAt, draft: d });
      else if (d.kind === "whatsapp_link") list.push({ key: `d:${d.id}`, kind: "whatsapp", at: d.createdAt, draft: d });
      else list.push({ key: `d:${d.id}`, kind: "profile", at: d.createdAt, draft: d });
    }
    // Lo que vence antes va primero; después, lo más antiguo.
    return list
      .filter((i) => !hidden.has(i.key))
      .sort((x, y) => {
        const ex = x.kind === "post" || x.kind === "connector" ? x.action.expiresAt : "9";
        const ey = y.kind === "post" || y.kind === "connector" ? y.action.expiresAt : "9";
        return ex.localeCompare(ey) || x.at.localeCompare(y.at);
      });
  }, [actions.data, drafts.data, hidden]);

  const counts = {
    todo: items.length,
    posts: items.filter((i) => i.kind === "post").length,
    connectors: items.filter((i) => i.kind === "connector").length,
    replies: items.filter((i) => i.kind === "reply" || i.kind === "whatsapp").length,
    profile: items.filter((i) => i.kind === "profile").length,
  };
  // Redes presentes en la bandeja, en el orden de siempre, para filtrar por red.
  const networks = (["linkedin", "facebook", "instagram", "tiktok", "telegram", "bluesky", "whatsapp"] as SocialNetwork[])
    .map((n) => ({ n, count: items.filter((i) => i.kind === "post" && networkOf(i.action) === n).length }))
    .filter((x) => x.count > 0);
  const shown = items.filter(
    (i) =>
      (filter === "todo" || (filter === "posts" && i.kind === "post") || (filter === "connectors" && i.kind === "connector") || (filter === "replies" && (i.kind === "reply" || i.kind === "whatsapp")) || (filter === "profile" && i.kind === "profile")) &&
      (network === "todas" || (i.kind === "post" && networkOf(i.action) === network)),
  );

  const publishedThisWeek = (actions.data ?? []).filter(
    (a) => a.status === "executed" && a.executedAt && Date.now() - new Date(a.executedAt).getTime() < 7 * 864e5,
  ).length;

  /** Oculta el elemento y confirma la decisión después de 5 s, salvo que se deshaga. */
  const later = useCallback(
    (key: string, message: string, commit: () => Promise<void>, undoNote = "Se deshizo.") => {
      setHidden((h) => new Set(h).add(key));
      const run = async () => {
        timers.current.delete(key);
        try {
          await commit();
        } catch (e) {
          toast((e as Error).message, { tone: "error", ms: 6000 });
        } finally {
          setHidden((h) => {
            const next = new Set(h);
            next.delete(key);
            return next;
          });
          reload();
        }
      };
      const timer = window.setTimeout(() => void run(), UNDO_MS);
      timers.current.set(key, { timer, commit: run });
      toast(message, {
        action: {
          label: "Deshacer",
          onClick: () => {
            const entry = timers.current.get(key);
            if (entry) window.clearTimeout(entry.timer);
            timers.current.delete(key);
            setHidden((h) => {
              const next = new Set(h);
              next.delete(key);
              return next;
            });
            toast(undoNote);
          },
        },
      });
    },
    [reload, toast],
  );

  const decide = (a: Action) => (kind: Decision, extra?: string) => {
    const who = name || undefined;
    const reason = extra;
    if (kind === "schedule" && extra) {
      later(`a:${a.id}`, `Programada para ${formatWhen(extra)}.`, async () => {
        await api.approve(a, who, extra);
      });
    } else if (kind === "reject") {
      later(`a:${a.id}`, reason ? `Rechazada: “${reason}”.` : "Rechazada.", async () => {
        await api.reject(a, who, reason);
      });
    } else if (kind === "approve") {
      later(`a:${a.id}`, "Aprobada.", async () => {
        await api.approve(a, who);
      });
    } else if (a.type === "connector_call") {
      const label = a.payload.connectorName ?? "el conector";
      later(`a:${a.id}`, `Se ejecutará en ${label} en 5 segundos.`, async () => {
        await (a.status === "approved" ? api.execute(a) : api.approveAndRun(a, who));
        toast(`Hecho en ${label}`);
      });
    } else {
      const label = NETWORK_LABEL[networkOf(a)];
      const isMessage = a.type === "send_message";
      later(`a:${a.id}`, isMessage ? `Se enviará por ${label} en 5 segundos.` : `Se publicará en ${label} en 5 segundos.`, async () => {
        if (a.status === "approved") await api.execute(a);
        else if (isMessage) await api.execute(await api.approve(a, who));
        else await api.approveAndRun(a, who);
        toast(isMessage ? `Enviado por ${label}` : `Publicada en ${label}`);
      });
    }
  };

  const finish = (d: Draft, message: string) => () =>
    later(`d:${d.id}`, message, async () => {
      await api.setDraftDone(d, true);
    });

  const decidedOnce = (actions.data ?? []).some((a) => a.approvedAt || a.rejectedAt);
  const steps = guideSteps(config, name, decidedOnce);
  const showGuide = Boolean(config) && !guideHidden && steps.some((st) => !st.done);
  const error = actions.error ?? drafts.error;
  const loading = !actions.data || !drafts.data;
  const firstPost = shown.find((i) => i.kind === "post" && i.action.status === "pending")?.key;

  return (
    <div className="page narrow hoy">
      <header className="ph">
        <div>
          <h1>
            {greeting()}
            {name ? `, ${name.split(" ")[0]}` : ""}
          </h1>
          <p className="lede">
            {loading
              ? "Revisando lo que preparó el asistente…"
              : counts.todo === 0
                ? "No tienes nada pendiente."
                : `Te ${counts.todo === 1 ? "espera" : "esperan"} ${plural(counts.todo, "cosa", "cosas")}. Nada sale sin tu aprobación.`}
            {publishedThisWeek > 0 && ` Esta semana publicaste ${plural(publishedThisWeek, "vez", "veces")}.`}
          </p>
        </div>
        {!writing && (
          <button className="btn ghost" onClick={() => setWriting(true)}>
            <PenLine size={15} /> Escribir una publicación
          </button>
        )}
      </header>

      {showGuide && (
        <Guide
          steps={steps}
          onHide={() => {
            setGuideHidden(true);
            try {
              localStorage.setItem(GUIDE_KEY, "1");
            } catch {
              /* sin almacenamiento */
            }
          }}
        />
      )}

      {config && !config.publishingEnabled && !Object.values(config.networks ?? {}).some(Boolean) && !showGuide && (
        <div className="callout">
          <div>
            <b>Ninguna red está conectada</b>
            <span>Puedes revisar y aprobar, pero nada se publicará hasta que conectes una.</span>
          </div>
          <a className="btn ghost sm callout-btn" href="#/ajustes/conexiones">Conectar una red</a>
        </div>
      )}

      {writing && <NewDraft config={config} onCreated={reload} onClose={() => setWriting(false)} toast={toast} />}

      <ErrorNote error={error} onRetry={reload} />
      {loading && !error && <Loading label="Cargando tu bandeja" />}

      {!loading && counts.todo > 0 && (
        <div className="chips" role="group" aria-label="Mostrar">
          {(
            [
              ["todo", "Todo"],
              ["posts", "Publicaciones"],
              ["connectors", "Conectores"],
              ["replies", "Mensajes"],
              ["profile", "Perfil"],
            ] as [Filter, string][]
          ).map(([k, label]) =>
            k === "todo" || counts[k] > 0 ? (
              <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
                {label} <span className="num">{counts[k]}</span>
              </button>
            ) : null,
          )}
        </div>
      )}

      {!loading && networks.length > 1 && (
        <div className="chips" role="group" aria-label="Red">
          <button className="chip" aria-pressed={network === "todas"} onClick={() => setNetwork("todas")}>
            Todas las redes
          </button>
          {networks.map(({ n, count }) => (
            <button key={n} className="chip" aria-pressed={network === n} onClick={() => setNetwork(n)}>
              {NETWORK_LABEL[n]} <span className="num">{count}</span>
            </button>
          ))}
        </div>
      )}

      {!loading && counts.todo === 0 && !writing && (
        <div className="panel">
          <Empty
            title="Todo al día"
            action={
              <button className="btn primary" onClick={() => setWriting(true)}>
                <PenLine size={15} /> Escribir una publicación
              </button>
            }
          >
            Cuando el asistente prepare una publicación, una respuesta, un cambio de perfil o una acción en un conector, aparecerá aquí.
          </Empty>
        </div>
      )}

      <div className="inbox">
        {shown.map((i) =>
          i.kind === "post" ? (
            <PostItem
              key={i.key}
              action={i.action}
              config={config}
              name={name}
              first={i.key === firstPost}
              onDecide={decide(i.action)}
              onEdited={reload}
              toast={toast}
            />
          ) : i.kind === "connector" ? (
            <ConnectorItem key={i.key} action={i.action} onDecide={decide(i.action)} />
          ) : i.kind === "reply" ? (
            <ReplyItem key={i.key} draft={i.draft} onDone={finish(i.draft, "Marcada como enviada.")} toast={toast} />
          ) : i.kind === "whatsapp" ? (
            <WhatsAppItem key={i.key} draft={i.draft} onDone={finish(i.draft, "Marcado como enviado.")} toast={toast} />
          ) : (
            <ProfileItem key={i.key} draft={i.draft} onDone={finish(i.draft, "Marcado como aplicado.")} toast={toast} />
          ),
        )}
      </div>

      {firstPost && (
        <p className="kbd-hint muted">
          Atajos para la primera publicación: <kbd>A</kbd> aprobar, <kbd>E</kbd> editar, <kbd>R</kbd> rechazar.
        </p>
      )}
    </div>
  );
}
