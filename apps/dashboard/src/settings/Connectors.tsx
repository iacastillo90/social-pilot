import { useEffect, useState } from "react";
import { ErrorNote, Loading, Pill } from "../ui";
import { api, type ConnectorDecision, type ConnectorStatus } from "../api";
import { CONNECTOR_DECISION_LABEL, CONNECTOR_STATE_LABEL, changedDecisions, connectorIdFrom } from "../connectors";

const STATE_TONE = { ok: "ok", error: "bad", off: "mute" } as const;

/**
 * Ajustes > Conectores: servidores MCP externos (calendario, correo, Notion,
 * GitHub…). El asistente usa sus herramientas con el permiso de cada una; lo que
 * escribe queda en Hoy hasta que lo apruebes.
 */
export function ConnectorsTab({ toast }: { toast: (t: string) => void }) {
  const [connectors, setConnectors] = useState<ConnectorStatus[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(null);
    api.connectors
      .list()
      .then(setConnectors)
      .catch((e: Error) => setError(e));
  }, [attempt]);

  const reload = () => setAttempt((n) => n + 1);
  const replace = (next: ConnectorStatus) => setConnectors((list) => (list ?? []).map((c) => (c.id === next.id ? next : c)));

  return (
    <section className="settings-block">
      <div className="sec-h">
        <h2>Conectores</h2>
        <p className="muted">
          Servidores MCP que suman herramientas al asistente. Lo que solo lee lo usa directo; lo que crea, envía o borra queda en Hoy esperando tu
          aprobación.
        </p>
        <p className="muted">
          Para que use archivos de tu computador, ejecuta ahí <code>corepack pnpm start:files</code> con la carpeta que elijas y agrégalo acá. Los pasos
          están en docs/ARCHIVOS.md. Para enviar desde tu WhatsApp Web, la guía y sus riesgos están en docs/WHATSAPP_WEB.md.
        </p>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      <AddConnector
        taken={(connectors ?? []).map((c) => c.id)}
        onAdded={(c) => {
          setConnectors((list) => [...(list ?? []), c]);
          toast(c.state === "ok" ? `${c.name} conectado` : `${c.name} quedó guardado, pero no responde todavía`);
        }}
        toast={toast}
      />
      {!connectors && !error && <Loading label="Cargando los conectores" />}
      {connectors && connectors.length === 0 && (
        <p className="muted">
          Todavía no hay conectores. Un servidor que solo funciona por stdio se conecta a través de un puente HTTP; la guía de despliegue explica cómo.
        </p>
      )}
      {connectors?.map((c) => (
        <ConnectorCard
          key={c.id}
          connector={c}
          onChange={replace}
          onRemoved={() => setConnectors((list) => (list ?? []).filter((x) => x.id !== c.id))}
          toast={toast}
        />
      ))}
    </section>
  );
}

function AddConnector({ taken, onAdded, toast }: { taken: string[]; onAdded: (c: ConnectorStatus) => void; toast: (t: string) => void }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const id = connectorIdFrom(name);
  const clash = Boolean(id) && taken.includes(id);

  return (
    <form
      className="panel cred-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!id || clash || !url.trim()) return;
        setBusy(true);
        api.connectors
          .create({ id, name: name.trim(), url: url.trim(), ...(token.trim() ? { token: token.trim() } : {}) })
          .then((c) => {
            onAdded(c);
            setName("");
            setUrl("");
            setToken("");
          })
          .catch((err: Error) => toast(err.message))
          .finally(() => setBusy(false));
      }}
    >
      <div className="field">
        <label htmlFor="connector-name">Nombre</label>
        <input id="connector-name" placeholder="Por ejemplo, Calendario" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        {name && (
          <small className={clash || !id ? "miss" : "muted"}>
            {!id ? "Usa al menos dos letras." : clash ? "Ya hay un conector con ese nombre." : `Sus herramientas se llamarán ${id}__…`}
          </small>
        )}
      </div>
      <div className="field">
        <label htmlFor="connector-url">Dirección del servidor MCP</label>
        <input id="connector-url" placeholder="https://… o http://nombre-del-contenedor:8000/mcp" value={url} onChange={(e) => setUrl(e.target.value)} />
        <small className="muted">Por internet va por https; http solo dentro de tu red.</small>
      </div>
      <div className="field">
        <label htmlFor="connector-token">Token (opcional)</label>
        <div className="field-input">
          <input id="connector-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
          <button className="btn primary" disabled={busy || !id || clash || !url.trim()}>
            Conectar
          </button>
        </div>
        <small className="muted">Se guarda cifrado y se manda como Bearer. No se vuelve a mostrar.</small>
      </div>
    </form>
  );
}

function ConnectorCard({
  connector: c,
  onChange,
  onRemoved,
  toast,
}: {
  connector: ConnectorStatus;
  onChange: (c: ConnectorStatus) => void;
  onRemoved: () => void;
  toast: (t: string) => void;
}) {
  const [chosen, setChosen] = useState<Record<string, ConnectorDecision>>({});
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const changes = changedDecisions(c.tools, chosen);

  const run = (work: Promise<ConnectorStatus>, ok: string) => {
    setBusy(true);
    work
      .then((next) => {
        onChange(next);
        setChosen({});
        toast(ok);
      })
      .catch((err: Error) => toast(err.message))
      .finally(() => setBusy(false));
  };

  return (
    <article className="panel connector" aria-label={`Conector ${c.name}`}>
      <header className="connector-h">
        <div>
          <b>{c.name}</b> <Pill tone={STATE_TONE[c.state]}>{CONNECTOR_STATE_LABEL[c.state]}</Pill>
          <small className="muted connector-url">{c.url}</small>
          {c.error && <small className="miss">{c.error}</small>}
        </div>
        <div className="connector-a">
          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(api.connectors.test(c.id), "Prueba hecha")}>
            Probar
          </button>
          <button
            type="button"
            className="btn ghost sm"
            disabled={busy}
            onClick={() => run(api.connectors.update(c.id, { enabled: !c.enabled }), c.enabled ? `${c.name} apagado` : `${c.name} encendido`)}
          >
            {c.enabled ? "Apagar" : "Encender"}
          </button>
          <button
            type="button"
            className="btn ghost sm"
            disabled={busy}
            aria-pressed={c.readOnly === true}
            title="Solo lectura: el asistente ve únicamente las herramientas que leen"
            onClick={() => run(api.connectors.update(c.id, { readOnly: !c.readOnly }), c.readOnly ? `${c.name} puede proponer cambios` : `${c.name} queda en solo lectura`)}
          >
            {c.readOnly ? "Permitir cambios" : "Solo lectura"}
          </button>
          <button
            type="button"
            className="btn ghost sm danger"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`¿Borrar ${c.name}? El asistente deja de ver sus herramientas y se borra su token.`)) return;
              api.connectors
                .remove(c.id)
                .then(() => {
                  onRemoved();
                  toast(`${c.name} borrado`);
                })
                .catch((err: Error) => toast(err.message));
            }}
          >
            Borrar
          </button>
        </div>
      </header>

      <form
        className="field connector-token"
        onSubmit={(e) => {
          e.preventDefault();
          if (!token.trim()) return;
          run(api.connectors.update(c.id, { token: token.trim() }), "Token guardado");
          setToken("");
        }}
      >
        <label htmlFor={`token-${c.id}`}>Token {c.token.set ? <small className="muted">guardado {c.token.masked}</small> : <small className="muted">sin token</small>}</label>
        <div className="field-input">
          <input id={`token-${c.id}`} type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
          <button className="btn ghost" disabled={busy || !token.trim()}>
            {c.token.set ? "Reemplazar" : "Guardar"}
          </button>
          {c.token.set && (
            <button type="button" className="btn ghost danger" disabled={busy} onClick={() => run(api.connectors.update(c.id, { token: null }), "Token borrado")}>
              Quitar
            </button>
          )}
        </div>
      </form>

      {c.tools.length > 0 && (
        <>
          <div className="table-wrap">
            <table className="table policy">
              <thead>
                <tr>
                  <th scope="col">Herramienta</th>
                  <th scope="col">Permiso</th>
                </tr>
              </thead>
              <tbody>
                {c.tools.map((t) => (
                  <tr key={t.name}>
                    <td>
                      <code>{t.name}</code> {t.readOnly && <small className="muted">solo lee</small>}
                      {t.description && <small className="muted policy-desc">{t.description}</small>}
                    </td>
                    <td>
                      <select
                        aria-label={`Permiso de ${t.name}`}
                        value={chosen[t.name] ?? t.decision}
                        onChange={(e) => setChosen({ ...chosen, [t.name]: e.target.value as ConnectorDecision })}
                      >
                        {(Object.keys(CONNECTOR_DECISION_LABEL) as ConnectorDecision[]).map((d) => (
                          <option key={d} value={d}>
                            {CONNECTOR_DECISION_LABEL[d]}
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
              className="btn primary"
              disabled={busy || Object.keys(changes).length === 0}
              onClick={() => run(api.connectors.update(c.id, { tools: changes }), "Permisos guardados")}
            >
              Guardar permisos
            </button>
          </div>
        </>
      )}
    </article>
  );
}
