import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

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
}: {
  fields: CredentialField[];
  values: Record<string, MaskedField>;
  onSave: (patch: Patch) => Promise<void>;
  extra?: ReactNode;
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
      setStatus({ kind: "ok", text: "Guardado." });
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
                  className="btn ghost small"
                  onClick={() => setCleared(new Set(cleared).add(field.key))}
                >
                  Borrar
                </button>
              )}
            </div>
            {isCleared && <span className="small error-text">Se borrará al guardar.</span>}
            {field.help && <span className="small muted">{field.help}</span>}
          </div>
        );
      })}
      <div className="row">
        <button className="btn primary" disabled={busy || !dirty}>
          {busy ? "Guardando…" : "Guardar"}
        </button>
        {extra}
        {status && <span className={status.kind === "ok" ? "ok-text small" : "error-text small"}>{status.text}</span>}
      </div>
    </form>
  );
}

function LlmSection({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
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
    <section className="settings-block">
      <h2>Modelo de lenguaje</h2>
      <p className="muted explain">
        El proveedor y la API key que usará el asistente para redactar y conversar. Puedes usar tu propia key o el
        gateway FreeLLMAPI que corre en tu equipo.
      </p>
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
          <span className="small muted">
            Desde Docker, tu equipo se alcanza como host.docker.internal. Si FreeLLMAPI escucha en otro puerto, cambia la
            URL base.
          </span>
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
          extra={
            <button type="button" className="btn ghost" disabled={testing} onClick={runTest}>
              {testing ? "Probando…" : "Probar conexión"}
            </button>
          }
        />
      )}
      {test && <p className={test.kind === "ok" ? "ok-text" : "error-note"}>{test.text}</p>}
    </section>
  );
}

function LinkedinExtras({ settings }: { settings: Settings }) {
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const li = settings.credentials.networks.linkedin ?? {};
  const canConnect = li.clientId?.set && li.clientSecret?.set;

  return (
    <div className="linkedin-extra">
      <p className="small muted">
        Registra esta URL de redirección en tu app de LinkedIn (pestaña Auth): <code>{settings.linkedinRedirectUri}</code>
      </p>
      <div className="row">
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
      {msg && <p className={msg.kind === "ok" ? "ok-text" : "error-note"}>{msg.text}</p>}
    </div>
  );
}

function NetworkCard({
  network,
  settings,
  onChange,
}: {
  network: NetworkDefinition;
  settings: Settings;
  onChange: (s: Settings) => void;
}) {
  const values = settings.credentials.networks[network.id] ?? {};
  const configured = Object.values(values).some((v) => v.set);
  const connected = network.id === "linkedin" ? Boolean(values.accessToken?.set) : configured;
  const [open, setOpen] = useState(network.supported);

  return (
    <article className={`network-card ${network.supported ? "" : "later"}`}>
      <header>
        <button type="button" className="network-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <h3>{network.label}</h3>
          <span className={`badge ${network.supported ? (connected ? "approved" : "pending") : "expired"}`}>
            {network.supported ? (connected ? "Conectada" : "Sin conectar") : configured ? "Próximamente, con datos guardados" : "Próximamente"}
          </span>
        </button>
      </header>
      {open && (
        <>
          <p className="small muted">
            {network.api}.
            {!network.supported && " Puedes guardar las credenciales desde ya; se usarán cuando se active esta red."}
          </p>
          {network.id === "linkedin" && <LinkedinExtras settings={settings} />}
          <CredentialForm
            fields={network.fields}
            values={values}
            onSave={async (patch) => onChange(await settingsApi.saveNetwork(network.id, patch))}
          />
        </>
      )}
    </article>
  );
}

export function SettingsView() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const oauthResult = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("linkedin");

  useEffect(() => {
    settingsApi
      .get()
      .then(setSettings)
      .catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <p className="error-note">No se pudo cargar la configuración: {error}</p>;
  if (!settings) return null;

  return (
    <>
      {oauthResult && (
        <p className={oauthResult === "ok" ? "notice ok" : "notice"}>{OAUTH_RESULT[oauthResult] ?? oauthResult}</p>
      )}
      <p className="muted explain">
        Las credenciales se guardan cifradas en tu equipo y nunca se muestran completas otra vez.
        {settings.encryption === "file-key" &&
          " Para más seguridad, define SOCIAL_PILOT_SECRET_KEY en .env: así la clave no vive junto a los datos."}
      </p>
      <LlmSection settings={settings} onChange={setSettings} />
      <section className="settings-block">
        <h2>Redes sociales</h2>
        <p className="muted explain">
          Solo se usan las APIs oficiales de cada red. Las credenciales guardadas aquí tienen prioridad sobre las
          variables de entorno.
        </p>
        <div className="networks">
          {settings.networks.map((n) => (
            <NetworkCard key={n.id} network={n} settings={settings} onChange={setSettings} />
          ))}
        </div>
      </section>
    </>
  );
}
