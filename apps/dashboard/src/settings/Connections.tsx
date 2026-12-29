import { CircleCheck, Link2 } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Pill } from "../ui";
import { settingsApi, type CredentialField, type MaskedField, type Patch, type Settings, type TokenStatus } from "../api";

const OAUTH_RESULT: Record<string, string> = {
  ok: "LinkedIn quedó conectado. Ya puedes publicar lo que apruebes.",
  cancelado: "Cancelaste la conexión en LinkedIn. No se guardó nada.",
  "estado-invalido": "El enlace de conexión venció o no es válido. Vuelve a pulsar Conectar LinkedIn.",
  "error-token": "LinkedIn no entregó un token. Revisa el Client Secret y que la URL de redirección esté registrada.",
  "sin-codigo": "LinkedIn no devolvió un código de autorización. Inténtalo otra vez.",
  "sin-app": "Faltan el Client ID o el Client Secret de tu app de LinkedIn.",
};

/** Formulario de un grupo de credenciales: solo envía lo que cambió. */
/** Una fecha guardada en ISO se muestra como AAAA-MM-DD, que es lo que acepta un campo de fecha. */
function shownValue(field: CredentialField, value: string | undefined): string {
  if (!value) return "";
  return field.type === "date" ? value.slice(0, 10) : value;
}

/** Texto corto del vencimiento para la etiqueta de cada red. */
export function expiryLabel(token: TokenStatus): string {
  if (token.state === "expired") return "Venció";
  if (token.daysLeft <= 0) return "Vence hoy";
  if (token.daysLeft === 1) return "Vence mañana";
  return `Vence en ${token.daysLeft} días`;
}

/** Etiqueta junto a la red, solo si vence pronto o ya venció. */
function ExpiryPill({ token }: { token: TokenStatus | undefined }) {
  if (!token || token.state === "ok") return null;
  return <Pill tone="person">{expiryLabel(token)}</Pill>;
}

/** Avisos de las conexiones que vencen pronto o ya vencieron, con cómo renovarlas. */
export function TokenWarnings({ tokens }: { tokens: TokenStatus[] }) {
  const pending = tokens.filter((t) => t.state !== "ok");
  if (pending.length === 0) return null;
  return (
    <div className="callout" role="status">
      {pending.map((t) => (
        <div key={t.network}>
          <strong>
            {t.label}: {expiryLabel(t).toLowerCase()}.
          </strong>{" "}
          {t.renew}
        </div>
      ))}
    </div>
  );
}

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
                type={field.secret ? "password" : field.type === "date" ? "date" : "text"}
                autoComplete="off"
                spellCheck={false}
                value={draft[field.key] ?? (field.secret ? "" : isCleared ? "" : shownValue(field, current.value))}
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

export function LlmSection({ settings, onChange, toast }: { settings: Settings; onChange: (s: Settings) => void; toast: (t: string) => void }) {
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
            URL base. Con el modelo <b>auto</b>, el chat y la voz piden la ruta rápida (auto:fast).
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
        <ExpiryPill token={(settings.tokens ?? []).find((t) => t.network === "linkedin")} />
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

export function ConnectionsTab({ settings, update, toast, oauthResult }: {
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
    telegram: ["channelId", "botToken"],
    bluesky: ["handle", "appPassword"],
    whatsapp: ["phoneNumberId", "accessToken"],
  };
  const tokenFor = (id: string) => (settings.tokens ?? []).find((t) => t.network === id);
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
      <TokenWarnings tokens={settings.tokens ?? []} />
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
            <ExpiryPill token={tokenFor(n.id)} />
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
