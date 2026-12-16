import { CircleCheck, Link2 } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { ErrorNote, Loading, PageHeader, Pill, ThemeToggle, useTheme } from "./ui";
import { ActivityPanel, LimitsPanel } from "./views";
import { api, getName, setName, settingsApi, type AssistantTool, type CredentialField, type MaskedField, type Patch, type Settings, type ToolDecision, type VoiceDevice } from "./api";
import { DECISION_LABEL, policyOverrides } from "./organizer";

const OAUTH_RESULT: Record<string, string> = {
  ok: "LinkedIn quedó conectado. Ya puedes publicar lo que apruebes.",
  cancelado: "Cancelaste la conexión en LinkedIn. No se guardó nada.",
  "estado-invalido": "El enlace de conexión venció o no es válido. Vuelve a pulsar Conectar LinkedIn.",
  "error-token": "LinkedIn no entregó un token. Revisa el Client Secret y que la URL de redirección esté registrada.",
  "sin-codigo": "LinkedIn no devolvió un código de autorización. Inténtalo otra vez.",
  "sin-app": "Faltan el Client ID o el Client Secret de tu app de LinkedIn.",
};

/** Formulario de un grupo de credenciales: solo envía lo que cambió. */
function CredentialForm({
  fields,
  values,
  onSave,
  extra,
  toast,
}: {
  fields: CredentialField[];
  values: Record<string, MaskedField>;
  onSave: (patch: Patch) => Promise<void>;
  extra?: ReactNode;
  toast: (t: string) => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const formId = useId();

  const dirty = Object.keys(draft).length > 0 || cleared.size > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const patch: Patch = {};
    for (const key of cleared) patch[key] = null;
    for (const [key, value] of Object.entries(draft)) patch[key] = value.trim() === "" ? null : value;
    setBusy(true);
    setStatus(null);
    try {
      await onSave(patch);
      setDraft({});
      setCleared(new Set());
      setStatus(null);
      toast("Credenciales guardadas");
    } catch (err) {
      setStatus({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="cred-form" onSubmit={submit}>
      {fields.map((field) => {
        const current = values[field.key] ?? { set: false };
        const isCleared = cleared.has(field.key);
        const id = `${formId}-${field.key}`;
        return (
          <div className="field" key={field.key}>
            <label htmlFor={id}>{field.label}</label>
            <div className="field-input">
              <input
                id={id}
                type={field.secret ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                value={draft[field.key] ?? (field.secret ? "" : isCleared ? "" : (current.value ?? ""))}
                placeholder={
                  field.secret && current.set && !isCleared
                    ? `${current.masked} guardado; escribe para reemplazarlo`
                    : (field.placeholder ?? "")
                }
                onChange={(e) => setDraft({ ...draft, [field.key]: e.target.value })}
              />
              {current.set && !isCleared && field.secret && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setCleared(new Set(cleared).add(field.key))}
                >
                  Borrar
                </button>
              )}
            </div>
            {isCleared && <small className="miss">Se borrará al guardar.</small>}
            {field.help && <small className="muted">{field.help}</small>}
          </div>
        );
      })}
      <div className="form-actions">
        <button className="btn primary" disabled={busy || !dirty}>
          {busy ? "Guardando…" : "Guardar"}
        </button>
        {extra}
      </div>
      {status && <p className="form-err">{status.text}</p>}
    </form>
  );
}

function LlmSection({ settings, onChange, toast }: { settings: Settings; onChange: (s: Settings) => void; toast: (t: string) => void }) {
  const llm = settings.credentials.llm;
  const [provider, setProvider] = useState(llm.provider?.value ?? "");
  const [test, setTest] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const def = settings.llmProviders.find((p) => p.id === provider);

  useEffect(() => setProvider(llm.provider?.value ?? ""), [llm.provider?.value]);

  async function changeProvider(id: string) {
    setProvider(id);
    const next = settings.llmProviders.find((p) => p.id === id);
    const patch: Patch = { provider: id || null };
    // Al cambiar de proveedor se propone su URL base; el usuario puede cambiarla.
    if (next?.defaultBaseUrl) patch.baseUrl = next.defaultBaseUrl;
    onChange(await settingsApi.saveLlm(patch));
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      const r = await settingsApi.testLlm();
      const modelNote =
        r.modelFound === false ? " El modelo configurado no aparece en la lista." : r.modelFound ? " El modelo está disponible." : "";
      setTest({ kind: "ok", text: `Conexión correcta: ${r.models.length} modelos.${modelNote}` });
    } catch (e) {
      setTest({ kind: "error", text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  }

  return (
    <section className="settings-block panel">
      <div className="sec-h">
        <h2>Asistente</h2>
        <p className="muted">
          El servicio de inteligencia artificial que redacta por ti. Si alguien te instaló Social Pilot, probablemente ya
          está listo: usa Probar conexión para comprobarlo.
        </p>
      </div>
      <div className="field">
        <label htmlFor="llm-provider">Proveedor</label>
        <select id="llm-provider" value={provider} onChange={(e) => void changeProvider(e.target.value)}>
          <option value="">Elige un proveedor</option>
          {settings.llmProviders.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {provider === "freellmapi" && (
          <small className="muted">
            Desde Docker, tu equipo se alcanza como host.docker.internal. Si FreeLLMAPI escucha en otro puerto, cambia la
            URL base.
          </small>
        )}
      </div>
      {provider && (
        <CredentialForm
          key={provider}
          fields={[
            { key: "baseUrl", label: "URL base", secret: false, placeholder: def?.defaultBaseUrl || "https://…/v1" },
            { key: "model", label: "Modelo", secret: false, placeholder: "por ejemplo, el id que muestra Probar conexión" },
            {
              key: "apiKey",
              label: def?.keyRequired ? "API key" : "API key (opcional)",
              secret: true,
            },
          ]}
          values={llm}
          onSave={async (patch) => onChange(await settingsApi.saveLlm(patch))}
          toast={toast}
          extra={
            <button type="button" className="btn ghost" disabled={testing} onClick={runTest}>
              {testing ? "Probando…" : "Probar conexión"}
            </button>
          }
        />
      )}
      {test && <p className={test.kind === "ok" ? "ok-text" : "form-err"}>{test.text}</p>}
    </section>
  );
}

function LinkedinCard({ settings, onChange, toast }: { settings: Settings; onChange: (s: Settings) => void; toast: (t: string) => void }) {
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const network = settings.networks.find((n) => n.id === "linkedin");
  const li = settings.credentials.networks.linkedin ?? {};
  const connected = Boolean(li.accessToken?.set);
  const canConnect = Boolean(li.clientId?.set && li.clientSecret?.set);

  async function connect() {
    try {
      const { url } = await settingsApi.startLinkedin();
      window.location.href = url;
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  async function test() {
    setTesting(true);
    setMsg(null);
    try {
      const r = await settingsApi.testNetwork("linkedin");
      setMsg({ kind: "ok", text: r.name ? `Todo bien: publicarás como ${r.name}.` : "Todo bien: la conexión funciona." });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  }

  return (
    <article className="panel conn">
      <header className="conn-h">
        <span className="conn-logo" aria-hidden="true">in</span>
        <div>
          <h3>LinkedIn</h3>
          <small className="muted">{connected ? "Social Pilot puede publicar lo que apruebes." : "Conéctalo para publicar lo que apruebes."}</small>
        </div>
        <Pill tone={connected ? "ok" : "person"}>{connected ? "Conectado" : "Sin conectar"}</Pill>
      </header>
      <div className="form-actions">
        {connected ? (
          <>
            <button type="button" className="btn ghost" disabled={testing} onClick={test}>
              <CircleCheck size={15} /> {testing ? "Comprobando…" : "Comprobar conexión"}
            </button>
            <button type="button" className="btn ghost" disabled={!canConnect} onClick={connect}>
              Volver a conectar
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn primary"
            disabled={!canConnect}
            onClick={connect}
          >
            <Link2 size={15} /> Conectar LinkedIn
          </button>
        )}
      </div>
      {!canConnect && !connected && (
        <p className="muted conn-note">
          Antes de conectar, quien instaló Social Pilot tiene que registrar una app de LinkedIn y guardar sus datos en
          Configuración avanzada, más abajo.
        </p>
      )}
      {msg && <p className={msg.kind === "ok" ? "ok-text" : "form-err"}>{msg.text}</p>}
      {network && (
        <details className="advanced">
          <summary>Configuración avanzada</summary>
          <p className="muted">
            Para quien instala Social Pilot. Registra esta URL de redirección en tu app de LinkedIn (pestaña Auth):{" "}
            <code>{settings.linkedinRedirectUri}</code>
          </p>
          <CredentialForm
            fields={network.fields}
            values={li}
            onSave={async (patch) => onChange(await settingsApi.saveNetwork("linkedin", patch))}
            toast={toast}
          />
        </details>
      )}
    </article>
  );
}

function ConnectionsTab({ settings, update, toast, oauthResult }: {
  settings: Settings;
  update: (s: Settings) => void;
  toast: (t: string) => void;
  oauthResult: string | null;
}) {
  const others = settings.networks.filter((n) => n.id !== "linkedin");
  /** Campos mínimos para publicar en cada red (los demás son opcionales). */
  const required: Record<string, string[]> = {
    facebook: ["pageId", "pageAccessToken"],
    instagram: ["igUserId", "accessToken"],
    tiktok: ["accessToken"],
    whatsapp: ["phoneNumberId", "accessToken"],
  };
  const ready = (id: string) => (required[id] ?? []).every((k) => settings.credentials.networks[id]?.[k]?.set);
  return (
    <section className="settings-block">
      <div className="sec-h">
        <h2>Conexiones</h2>
        <p className="muted">Solo se usan las APIs oficiales de cada red. Tus claves se guardan cifradas en tu equipo.</p>
      </div>
      {oauthResult && (
        <div className={oauthResult === "ok" ? "callout ok" : "callout"}>
          <div>{OAUTH_RESULT[oauthResult] ?? oauthResult}</div>
        </div>
      )}
      <LinkedinCard settings={settings} onChange={update} toast={toast} />
      <h3 className="sub-h">Otras redes</h3>
      <p className="muted">
        Todo pasa por la cola: nada se publica ni se envía sin tu aprobación. También puedes definir las claves como variables de
        entorno del servidor (ver <code>.env.example</code>).
      </p>
      {others.map((n) => (
        <details key={n.id} className="advanced later-net">
          <summary>
            {n.label} <Pill tone={ready(n.id) ? "ok" : "mute"}>{ready(n.id) ? "Con claves" : "Sin conectar"}</Pill>
          </summary>
          <p className="muted">{n.api}.</p>
          <CredentialForm
            fields={n.fields}
            values={settings.credentials.networks[n.id] ?? {}}
            onSave={async (patch) => update(await settingsApi.saveNetwork(n.id, patch))}
            toast={toast}
          />
        </details>
      ))}
      {settings.encryption === "file-key" && (
        <details className="advanced">
          <summary>Seguridad de las claves</summary>
          <p className="muted">
            La clave que cifra tus credenciales está guardada junto a los datos. Para más seguridad, define{" "}
            <code>SOCIAL_PILOT_SECRET_KEY</code> en el archivo <code>.env</code> del servidor.
          </p>
        </details>
      )}
    </section>
  );
}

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

/**
 * Qué puede hacer el asistente sin preguntar. Lo que publica o envía siempre
 * pasa además por la cola: aunque diga "Sin preguntar", solo crea el borrador.
 */
function ToolPolicySection({ toast }: { toast: (t: string) => void }) {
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

/** Dispositivos de voz (ESP32-S3): cada uno con su token, que se muestra una sola vez. */
function DevicesTab({ toast }: { toast: (t: string) => void }) {
  const [devices, setDevices] = useState<VoiceDevice[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [name, setDeviceName] = useState("");
  const [created, setCreated] = useState<{ device: VoiceDevice; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Detrás del proxy con TLS el equipo entra por la misma URL del panel; en la red local, al puerto de voz.
  const server =
    window.location.protocol === "https:" ? `wss://${window.location.host}/voice` : `ws://${window.location.hostname}:8790`;

  useEffect(() => {
    setError(null);
    api.devices
      .list()
      .then(setDevices)
      .catch((e: Error) => setError(e));
  }, [attempt]);

  const reload = () => setAttempt((n) => n + 1);

  return (
    <section className="settings-block">
      <div className="sec-h">
        <h2>Dispositivos de voz</h2>
        <p className="muted">Cada asistente físico (ESP32-S3) entra con su propio token. Si perdés uno, lo borrás acá y los demás siguen andando.</p>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      <form
        className="panel cred-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          setBusy(true);
          api.devices
            .create(name.trim())
            .then((result) => {
              setCreated(result);
              setDeviceName("");
              reload();
            })
            .catch((err: Error) => toast(err.message))
            .finally(() => setBusy(false));
        }}
      >
        <div className="field">
          <label htmlFor="device-name">Nuevo dispositivo</label>
          <div className="field-input">
            <input id="device-name" placeholder="Por ejemplo, Living" value={name} maxLength={80} onChange={(e) => setDeviceName(e.target.value)} />
            <button className="btn primary" disabled={busy || !name.trim()}>
              Agregar
            </button>
          </div>
        </div>
      </form>
      {created && (
        <div className="panel device-token" role="status">
          <b>Token de “{created.device.name}”: copialo ahora, no se vuelve a mostrar.</b>
          <div className="field-input">
            <input readOnly value={created.token} aria-label="Token del dispositivo" onFocus={(e) => e.currentTarget.select()} />
            <button
              type="button"
              className="btn ghost"
              onClick={() =>
                void navigator.clipboard
                  .writeText(created.token)
                  .then(() => toast("Token copiado"))
                  .catch(() => toast("No se pudo copiar; seleccionalo y copialo a mano"))
              }
            >
              Copiar
            </button>
          </div>
          <ol className="fine">
            <li>Encendé el equipo: la primera vez crea la red Wi-Fi <code>SocialPilot-XXXX</code>.</li>
            <li>
              Conectate a esa red y abrí <code>http://192.168.4.1</code>.
            </li>
            <li>
              Elegí tu Wi-Fi y pegá el servidor (<code>{server}</code>, o la IP de esta máquina en tu red) y el token.
            </li>
          </ol>
          <button type="button" className="btn ghost sm" onClick={() => setCreated(null)}>
            Listo, ya lo guardé
          </button>
        </div>
      )}
      {devices && devices.length === 0 && <p className="muted">Todavía no hay dispositivos. El token compartido de la voz sigue sirviendo mientras tanto.</p>}
      {devices && devices.length > 0 && (
        <div className="panel">
          <ul className="org-list">
            {devices.map((d) => (
              <li key={d.id}>
                <div className="org-main">
                  <b>{d.name}</b>
                  <span className="muted">
                    {[
                      `token …${d.tokenHint}`,
                      d.lastSeenAt ? `última conexión ${new Date(d.lastSeenAt).toLocaleString("es")}` : "nunca se conectó",
                      d.firmware ? `firmware ${d.firmware}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn ghost sm danger"
                  onClick={() => {
                    if (!window.confirm(`¿Borrar “${d.name}”? Va a dejar de poder conectarse hasta que le des un token nuevo.`)) return;
                    api.devices
                      .remove(d.id)
                      .then(() => {
                        toast("Dispositivo borrado");
                        reload();
                      })
                      .catch((err: Error) => toast(err.message));
                  }}
                >
                  Borrar
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

const TABS = [
  ["conexiones", "Conexiones"],
  ["asistente", "Asistente"],
  ["dispositivos", "Dispositivos"],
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
      {current === "dispositivos" && <DevicesTab toast={toast} />}
      {current === "general" && <GeneralTab toast={toast} />}
      {current === "actividad" && <ActivityPanel />}
      {current === "limites" && <LimitsPanel />}
    </div>
  );
}
