import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDays, Inbox, ListChecks, MessageCircle, Settings as SettingsIcon, UserRound } from "lucide-react";

import { api, ApiError, getToken, setToken, type AppConfig } from "./api";
import { CameraIndicator, useFaceGreeting } from "./camera/greeting";
import { ChatView } from "./Chat";
import { OrganizerView } from "./Organizer";
import { freshNotifications } from "./organizer";
import { noticeView } from "./routines";
import { HoyView } from "./Hoy";
import { SettingsView } from "./Settings";
import { BrandMark, useTheme, useToasts } from "./ui";
import { CalendarView } from "./views";
import { ProfileView } from "./Profile";

/*
 * Cada destino responde a una pregunta del cliente: qué me toca hoy, qué le
 * pido al asistente, quién soy en la red, qué se publicó y cómo está configurado.
 */
const NAV = [
  { id: "hoy", label: "Hoy", icon: Inbox },
  { id: "asistente", label: "Asistente", icon: MessageCircle },
  { id: "organizador", label: "Organizador", icon: ListChecks },
  { id: "perfil", label: "Perfil", icon: UserRound },
  { id: "calendario", label: "Calendario", icon: CalendarDays },
  { id: "ajustes", label: "Ajustes", icon: SettingsIcon },
] as const;

type View = (typeof NAV)[number]["id"];

/** Rutas anteriores al rediseño, para que enlaces guardados sigan funcionando. */
const LEGACY: Record<string, string> = {
  resumen: "hoy",
  aprobaciones: "hoy",
  conversaciones: "hoy",
  publicaciones: "calendario",
  configuracion: "ajustes/conexiones",
  auditoria: "ajustes/actividad",
  cupos: "ajustes/limites",
};

function parseHash(): { view: View; sub: string } {
  const [path = "", query] = window.location.hash.replace(/^#\/?/, "").split("?");
  const [first = "", second = ""] = path.split("/");
  const legacy = LEGACY[first];
  if (legacy) {
    window.history.replaceState(null, "", `#/${legacy}${query ? `?${query}` : ""}`);
    return parseHash();
  }
  const view = (NAV.find((n) => n.id === first)?.id ?? "hoy") as View;
  return { view, sub: second };
}

function TokenGate({ onSaved }: { onSaved: () => void }) {
  const [value, setValue] = useState(getToken());
  return (
    <div className="gate">
      <form
        className="gate-form"
        onSubmit={(e) => {
          e.preventDefault();
          setToken(value.trim());
          onSaved();
        }}
      >
        <BrandMark size={36} />
        <h1>Entrar a Social Pilot</h1>
        <label htmlFor="token">Clave de acceso</label>
        <input id="token" type="password" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        <p className="fine">
          Se genera al primer arranque en el archivo <code>dashboard.token</code> del almacenamiento. Con Docker:{" "}
          <code>docker compose exec backend cat /data/dashboard.token</code>
        </p>
        <button className="btn primary block">Entrar</button>
      </form>
    </div>
  );
}

export function App() {
  useTheme();
  const [route, setRoute] = useState(parseHash);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [authError, setAuthError] = useState(false);
  const [pending, setPending] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const { toast, view: toastView } = useToasts();
  const { view, sub } = route;

  useEffect(() => {
    const onHash = () => {
      setRoute(parseHash());
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.title = `${NAV.find((n) => n.id === view)?.label ?? ""} · Social Pilot`;
  }, [view]);

  const loadConfig = useCallback(() => {
    api
      .config()
      .then((c) => {
        setConfig(c);
        setAuthError(false);
      })
      .catch((e) => setAuthError(e instanceof ApiError && e.status === 401));
  }, []);

  useEffect(loadConfig, [attempt, view, loadConfig]);

  /** Cuenta lo que espera al cliente en Hoy: publicaciones por decidir y borradores sin aplicar. */
  const refreshPending = useCallback(() => {
    Promise.all([api.actions(), api.drafts()])
      .then(([actions, drafts]) => {
        const posts = actions.filter((a) => a.status === "pending" || (a.status === "approved" && !a.scheduledFor && !a.executeRequestedAt)).length;
        setPending(posts + drafts.filter((d) => !d.doneAt).length);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!config) return;
    refreshPending();
    const t = window.setInterval(refreshPending, 10000);
    return () => window.clearInterval(t);
  }, [config, view, refreshPending]);

  useReminderNotifications(Boolean(config), toast);
  const camera = useFaceGreeting(Boolean(config) && !authError, toast);

  if (authError) return <TokenGate onSaved={() => setAttempt((n) => n + 1)} />;

  const badge = (id: View) =>
    id === "hoy" && pending > 0 ? <em aria-label={`${pending} esperan tu revisión`}>{pending}</em> : null;

  return (
    <div className="shell">
      <a className="skip" href="#main">
        Saltar al contenido
      </a>
      <aside className="side" aria-label="Navegación principal">
        <div className="side-logo">
          <BrandMark />
          <span>
            <b>Social Pilot</b>
            <small>Asistente de LinkedIn</small>
          </span>
        </div>
        <nav>
          {NAV.map((n) => (
            <a key={n.id} href={`#/${n.id}`} className={view === n.id ? "on" : ""} aria-current={view === n.id ? "page" : undefined} title={n.label}>
              <n.icon size={18} strokeWidth={1.75} />
              <span className="nav-l">{n.label}</span>
              {badge(n.id)}
            </a>
          ))}
        </nav>
        <CameraIndicator status={camera} />
        <a className="side-status" href="#/ajustes/conexiones">
          <span className={`dot ${config?.publishingEnabled ? "on" : ""}`} aria-hidden="true" />
          <span className="nav-l">{config?.publishingEnabled ? "Conectado a LinkedIn" : "LinkedIn sin conectar"}</span>
        </a>
      </aside>

      <div className="main">
        <header className="top">
          <div className="top-logo">
            <BrandMark size={24} />
            <b>Social Pilot</b>
          </div>
          <CameraIndicator status={camera} />
        </header>

        <main id="main" className={`view view-${view}`} key={view}>
          {view === "hoy" && <HoyView config={config} onChanged={refreshPending} toast={toast} />}
          {view === "asistente" && <ChatView sub={sub} toast={toast} onChanged={refreshPending} />}
          {view === "organizador" && <OrganizerView tab={sub} toast={toast} />}
          {view === "perfil" && <ProfileView tab={sub} toast={toast} />}
          {view === "calendario" && <CalendarView config={config} toast={toast} />}
          {view === "ajustes" && <SettingsView tab={sub} toast={toast} onSaved={loadConfig} />}
        </main>
      </div>

      <nav className="tabbar" aria-label="Navegación">
        {NAV.map((n) => (
          <a key={n.id} href={`#/${n.id}`} className={view === n.id ? "on" : ""} aria-current={view === n.id ? "page" : undefined}>
            <n.icon size={20} strokeWidth={1.75} />
            <span>{n.label}</span>
            {badge(n.id)}
          </a>
        ))}
      </nav>

      {toastView}
    </div>
  );
}

/**
 * Recordatorios que vencieron: un aviso en pantalla con "Listo" para darlo por
 * visto y, si la pestaña está en segundo plano y hay permiso, una notificación
 * del navegador. Cada aviso se muestra una sola vez por pestaña.
 */
function useReminderNotifications(enabled: boolean, toast: ReturnType<typeof useToasts>["toast"]) {
  const shown = useRef(new Set<string>());
  useEffect(() => {
    if (!enabled) return;
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      // Se pide una sola vez y solo tras un gesto de la persona (requisito de los navegadores).
      const ask = () => void Notification.requestPermission().catch(() => undefined);
      window.addEventListener("pointerdown", ask, { once: true });
    }
    const poll = () => {
      api.notifications
        .unseen()
        .then((list) => {
          for (const n of freshNotifications(list, shown.current)) {
            shown.current.add(n.id);
            const { heading, text, href } = noticeView(n);
            const seen = () => void api.notifications.seen(n.id).catch(() => undefined);
            toast(text, {
              ms: 15000,
              action: href
                ? {
                    label: "Ver",
                    onClick: () => {
                      seen();
                      window.location.hash = href;
                    },
                  }
                : { label: "Listo", onClick: seen },
            });
            if (document.hidden && typeof Notification !== "undefined" && Notification.permission === "granted") {
              new Notification(heading, { body: n.title, tag: n.id });
            }
          }
        })
        .catch(() => undefined);
    };
    poll();
    const t = window.setInterval(poll, 20000);
    return () => window.clearInterval(t);
  }, [enabled, toast]);
}
