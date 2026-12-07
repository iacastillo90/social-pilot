import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  ClipboardCheck,
  Gauge,
  LayoutGrid,
  MessagesSquare,
  ScrollText,
  Send,
  Settings as SettingsIcon,
  UserRoundPen,
} from "lucide-react";

import { api, ApiError, getToken, setToken, type AppConfig } from "./api";
import { SettingsView } from "./Settings";
import { BrandMark, ThemeToggle, useTheme, useToasts } from "./ui";
import {
  ApprovalsView,
  AuditView,
  ConversationsView,
  OverviewView,
  PostsView,
  ProfileView,
  QuotaView,
} from "./views";

const NAV = [
  { id: "resumen", label: "Resumen", short: "Resumen", icon: LayoutGrid },
  { id: "aprobaciones", label: "Aprobaciones", short: "Aprobar", icon: ClipboardCheck },
  { id: "publicaciones", label: "Publicaciones", short: "Posts", icon: Send },
  { id: "conversaciones", label: "Conversaciones", short: "Chats", icon: MessagesSquare },
  { id: "perfil", label: "Cambios de perfil", short: "Perfil", icon: UserRoundPen },
  { id: "auditoria", label: "Auditoría", short: "Auditoría", icon: ScrollText },
  { id: "cupos", label: "Cupos", short: "Cupos", icon: Gauge },
  { id: "configuracion", label: "Configuración", short: "Ajustes", icon: SettingsIcon },
] as const;

type View = (typeof NAV)[number]["id"];

function currentView(): View {
  const id = window.location.hash.replace("#/", "").split("?")[0];
  return (NAV.find((n) => n.id === id)?.id ?? "resumen") as View;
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
        <label htmlFor="token">Token del dashboard</label>
        <input id="token" type="password" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        <p className="fine">Es el valor de DASHBOARD_TOKEN configurado en el servidor.</p>
        <button className="btn primary block">Entrar</button>
      </form>
    </div>
  );
}

export function App() {
  const [theme, setTheme] = useTheme();
  const [view, setView] = useState<View>(currentView);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [authError, setAuthError] = useState(false);
  const [pending, setPending] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const { toast, view: toastView } = useToasts();

  useEffect(() => {
    const onHash = () => {
      setView(currentView());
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

  const refreshPending = useCallback(() => {
    api
      .actions("pending")
      .then((a) => setPending(a.length))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!config) return;
    refreshPending();
    const t = window.setInterval(refreshPending, 10000);
    return () => window.clearInterval(t);
  }, [config, view, refreshPending]);

  const go = (v: string) => {
    window.location.hash = `#/${v}`;
  };

  if (authError) return <TokenGate onSaved={() => setAttempt((n) => n + 1)} />;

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
              {n.id === "aprobaciones" && pending > 0 && <em aria-label={`${pending} esperan tu revisión`}>{pending}</em>}
            </a>
          ))}
        </nav>
        <div className="side-status">
          <span className={`dot ${config?.publishingEnabled ? "on" : ""}`} aria-hidden="true" />
          <span className="nav-l">{config?.publishingEnabled ? "Conectado a LinkedIn" : "LinkedIn sin conectar"}</span>
        </div>
      </aside>

      <div className="main">
        <header className="top">
          <div className="top-logo">
            <BrandMark size={24} />
            <b>Social Pilot</b>
          </div>
          <div className="top-r">
            <ThemeToggle theme={theme} setTheme={setTheme} />
            <button
              className="icon-btn bell"
              onClick={() => go("aprobaciones")}
              aria-label={`Esperan tu revisión: ${pending}`}
              title="Esperan tu revisión"
            >
              <Bell size={18} strokeWidth={1.75} />
              {pending > 0 && <i />}
            </button>
          </div>
        </header>

        <main id="main" className={`view view-${view}`} key={view}>
          {view === "resumen" && <OverviewView go={go} />}
          {view === "aprobaciones" && <ApprovalsView config={config} onChanged={refreshPending} toast={toast} />}
          {view === "publicaciones" && <PostsView />}
          {view === "conversaciones" && <ConversationsView toast={toast} />}
          {view === "perfil" && <ProfileView toast={toast} />}
          {view === "auditoria" && <AuditView />}
          {view === "cupos" && <QuotaView />}
          {view === "configuracion" && <SettingsView toast={toast} onSaved={loadConfig} />}
        </main>
      </div>

      <nav className="tabbar scroll-x" aria-label="Navegación">
        {NAV.map((n) => (
          <a key={n.id} href={`#/${n.id}`} className={view === n.id ? "on" : ""} aria-current={view === n.id ? "page" : undefined}>
            <n.icon size={20} strokeWidth={1.75} />
            <span>{n.short}</span>
            {n.id === "aprobaciones" && pending > 0 && <em>{pending}</em>}
          </a>
        ))}
      </nav>

      {toastView}
    </div>
  );
}
