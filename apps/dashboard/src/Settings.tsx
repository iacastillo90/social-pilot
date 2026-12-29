import { useEffect, useState } from "react";
import { ErrorNote, Loading, PageHeader, ThemeToggle, useTheme } from "./ui";
import { ActivityPanel, LimitsPanel } from "./views";
import { getName, setName, settingsApi, type Settings } from "./api";
import { CameraTab } from "./settings/Camera";
import { ConnectionsTab, LlmSection } from "./settings/Connections";
import { ConnectorsTab } from "./settings/Connectors";
import { DevicesTab } from "./settings/Devices";
import { SkillsTab } from "./settings/Skills";
import { TelegramTab } from "./settings/Telegram";
import { ToolPolicySection } from "./settings/ToolPolicy";

function GeneralTab({ toast }: { toast: (t: string) => void }) {
  const [theme, setTheme] = useTheme();
  const [name, setLocalName] = useState(getName);
  return (
    <section className="settings-block">
      <div className="sec-h">
        <h2>General</h2>
        <p className="muted">Preferencias de este navegador.</p>
      </div>
      <form
        className="panel cred-form"
        onSubmit={(e) => {
          e.preventDefault();
          setName(name.trim());
          toast("Nombre guardado");
        }}
      >
        <div className="field">
          <label htmlFor="pref-name">Tu nombre</label>
          <div className="field-input">
            <input id="pref-name" value={name} maxLength={100} autoComplete="name" onChange={(e) => setLocalName(e.target.value)} />
            <button className="btn ghost" disabled={name.trim() === getName()}>Guardar</button>
          </div>
          <small className="muted">Se usa en el saludo, en la vista previa y para anotar quién aprobó cada publicación.</small>
        </div>
        <div className="field">
          <span className="label">Tema</span>
          <ThemeToggle theme={theme} setTheme={setTheme} labels />
        </div>
      </form>
    </section>
  );
}

const TABS = [
  ["conexiones", "Conexiones"],
  ["asistente", "Asistente"],
  ["habilidades", "Habilidades"],
  ["conectores", "Conectores"],
  ["dispositivos", "Dispositivos"],
  ["camara", "Cámara"],
  ["telegram", "Telegram"],
  ["general", "General"],
  ["actividad", "Actividad"],
  ["limites", "Límites"],
] as const;
type Tab = (typeof TABS)[number][0];

export function SettingsView({ tab, toast, onSaved }: { tab: string; toast: (t: string) => void; onSaved: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current: Tab = (TABS.find(([id]) => id === tab)?.[0] ?? "conexiones") as Tab;
  const oauthResult = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("linkedin");
  const needsSettings = current === "conexiones" || current === "asistente";

  useEffect(() => {
    if (!needsSettings) return;
    setError(null);
    settingsApi
      .get()
      .then(setSettings)
      .catch((e: Error) => setError(e));
  }, [attempt, needsSettings]);

  const update = (s: Settings) => {
    setSettings(s);
    onSaved();
  };

  return (
    <div className="page narrow">
      <PageHeader title="Ajustes" />
      <nav className="tabs scroll-x" aria-label="Secciones de ajustes">
        {TABS.map(([id, label]) => (
          <a key={id} href={`#/ajustes/${id}`} className={current === id ? "on" : ""} aria-current={current === id ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {needsSettings && error && <ErrorNote error={error} onRetry={() => setAttempt((n) => n + 1)} />}
      {needsSettings && !settings && !error && <Loading label="Cargando los ajustes" />}
      {current === "conexiones" && settings && <ConnectionsTab settings={settings} update={update} toast={toast} oauthResult={oauthResult} />}
      {current === "asistente" && settings && <LlmSection settings={settings} onChange={update} toast={toast} />}
      {current === "asistente" && settings && <ToolPolicySection toast={toast} />}
      {current === "habilidades" && <SkillsTab toast={toast} />}
      {current === "conectores" && <ConnectorsTab toast={toast} />}
      {current === "dispositivos" && <DevicesTab toast={toast} />}
      {current === "camara" && <CameraTab toast={toast} />}
      {current === "telegram" && <TelegramTab toast={toast} />}
      {current === "general" && <GeneralTab toast={toast} />}
      {current === "actividad" && <ActivityPanel />}
      {current === "limites" && <LimitsPanel />}
    </div>
  );
}
