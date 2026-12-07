import { ChevronDown } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { ErrorNote, Loading, PageHeader, Pill } from "./ui";
import { settingsApi, type CredentialField, type MaskedField, type NetworkDefinition, type Patch, type Settings } from "./api";

const OAUTH_RESULT: Record<string, string> = {
  ok: "LinkedIn quedó conectado. Ya puedes publicar lo que apruebes.",
  cancelado: "Cancelaste la conexión en LinkedIn. No se guardó nada.",
  "estado-invalido": "El enlace de conexión venció o no es válido. Vuelve a pulsar Conectar con LinkedIn.",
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
        <h2>Modelo de lenguaje</h2>
        <p className="muted">
          El proveedor y la API key que usará el asistente para redactar y conversar. Puedes usar tu propia key o el
          gateway FreeLLMAPI que corre en tu equipo.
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

function LinkedinExtras({ settings }: { settings: Settings }) {
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const li = settings.credentials.networks.linkedin ?? {};
  const canConnect = li.clientId?.set && li.clientSecret?.set;

  return (
    <div className="linkedin-extra">
      <p className="muted">
        Registra esta URL de redirección en tu app de LinkedIn (pestaña Auth): <code>{settings.linkedinRedirectUri}</code>
      </p>
      <div className="form-actions">
        <button
          type="button"
          className="btn primary"
          disabled={!canConnect}
          title={canConnect ? undefined : "Guarda primero el Client ID y el Client Secret"}
          onClick={async () => {
            try {
              const { url } = await settingsApi.startLinkedin();
              window.location.href = url;
            } catch (e) {
              setMsg({ kind: "error", text: (e as Error).message });
            }
          }}
        >
          Conectar con LinkedIn
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={!li.accessToken?.set}
          onClick={async () => {
            try {
              const r = await settingsApi.testNetwork("linkedin");
              setMsg({ kind: "ok", text: `Token válido${r.name ? ` para ${r.name}` : ""} (${r.authorUrn}).` });
            } catch (e) {
              setMsg({ kind: "error", text: (e as Error).message });
            }
          }}
        >
          Probar token
        </button>
      </div>
      {msg && <p className={msg.kind === "ok" ? "ok-text" : "form-err"}>{msg.text}</p>}
    </div>
  );
}

function NetworkCard({
  network,
  settings,
  onChange,
  toast,
}: {
  network: NetworkDefinition;
  settings: Settings;
  onChange: (s: Settings) => void;
  toast: (t: string) => void;
}) {
  const values = settings.credentials.networks[network.id] ?? {};
  const configured = Object.values(values).some((v) => v.set);
  const connected = network.id === "linkedin" ? Boolean(values.accessToken?.set) : configured;
  const [open, setOpen] = useState(network.supported);

  return (
    <article className={`panel network-card ${network.supported ? "" : "later"}`}>
      <header>
        <button type="button" className="network-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <h3>{network.label}</h3>
          <Pill tone={network.supported ? (connected ? "ok" : "person") : "mute"}>
            {network.supported ? (connected ? "Conectada" : "Sin conectar") : configured ? "Próximamente, con datos guardados" : "Próximamente"}
          </Pill>
          <ChevronDown size={16} className={`chev ${open ? "up" : ""}`} aria-hidden="true" />
        </button>
      </header>
      {open && (
        <>
          <p className="muted net-api">
            {network.api}.
            {!network.supported && " Puedes guardar las credenciales desde ya; se usarán cuando se active esta red."}
          </p>
          {network.id === "linkedin" && <LinkedinExtras settings={settings} />}
          <CredentialForm
            fields={network.fields}
            values={values}
            onSave={async (patch) => onChange(await settingsApi.saveNetwork(network.id, patch))}
            toast={toast}
          />
        </>
      )}
    </article>
  );
}

export function SettingsView({ toast, onSaved }: { toast: (t: string) => void; onSaved: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const oauthResult = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("linkedin");

  useEffect(() => {
    setError(null);
    settingsApi
      .get()
      .then(setSettings)
      .catch((e: Error) => setError(e));
  }, [attempt]);

  if (error)
    return (
      <div className="page narrow">
        <ErrorNote error={error} onRetry={() => setAttempt((n) => n + 1)} />
      </div>
    );
  if (!settings)
    return (
      <div className="page narrow">
        <Loading label="Cargando la configuración" />
      </div>
    );

  const update = (s: Settings) => {
    setSettings(s);
    onSaved();
  };

  return (
    <div className="page narrow">
      <PageHeader
        title="Configuración"
        lede={
          <>
            Tus credenciales se guardan cifradas en tu equipo y nunca se vuelven a mostrar completas.
            {settings.encryption === "file-key" &&
              " Para más seguridad, define SOCIAL_PILOT_SECRET_KEY en .env: así la clave no vive junto a los datos."}
          </>
        }
      />
      {oauthResult && (
        <div className={oauthResult === "ok" ? "callout ok" : "callout"}>
          <div>{OAUTH_RESULT[oauthResult] ?? oauthResult}</div>
        </div>
      )}
      <LlmSection settings={settings} onChange={update} toast={toast} />
      <section className="settings-block">
        <div className="sec-h">
          <h2>Redes sociales</h2>
          <p className="muted">
            Solo se usan las APIs oficiales de cada red. Lo que guardes aquí tiene prioridad sobre las variables de entorno.
          </p>
        </div>
        <div className="networks">
          {settings.networks.map((n) => (
            <NetworkCard key={n.id} network={n} settings={settings} onChange={update} toast={toast} />
          ))}
        </div>
      </section>
    </div>
  );
}
