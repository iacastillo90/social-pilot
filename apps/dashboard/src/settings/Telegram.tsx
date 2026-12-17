import { useEffect, useState } from "react";

import { api, type TelegramState } from "../api";
import { ErrorNote, Loading, Pill } from "../ui";

/*
 * Ajustes > Telegram: quién puede conversar con el asistente por Telegram.
 * Quien le escribe al bot por primera vez recibe un código; acá se compara y se
 * aprueba. Aprobar publicaciones desde Telegram sigue dependiendo de las
 * variables del servidor, no de esta lista.
 */
export function TelegramTab({ toast }: { toast: (t: string) => void }) {
  const [state, setState] = useState<TelegramState | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(null);
    api.telegram
      .get()
      .then(setState)
      .catch((e: Error) => setError(e));
  }, [attempt]);

  const reload = () => setAttempt((n) => n + 1);
  const act = (work: Promise<unknown>, ok: string) => {
    setBusy(true);
    work
      .then(() => {
        toast(ok);
        reload();
      })
      .catch((err: Error) => toast(err.message))
      .finally(() => setBusy(false));
  };

  return (
    <section className="settings-block telegram">
      <div className="sec-h">
        <h2>Telegram</h2>
        <p className="muted">Conversá con el asistente desde Telegram, con la misma memoria y las mismas reglas que acá. Nada se publica sin tu aprobación.</p>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {!state && !error && <Loading label="Cargando Telegram" />}
      {state && (
        <>
          <div className="panel tg-status">
            <p>
              {state.enabled ? <Pill tone="ok">Bot activo</Pill> : <Pill>Sin configurar</Pill>}{" "}
              {state.enabled && (state.approvals ? <Pill tone="info">También aprueba publicaciones</Pill> : <Pill>Solo conversa</Pill>)}
            </p>
            {state.error && <p className="load-err">{state.error}</p>}
            {!state.enabled && !state.error && (
              <p className="muted">
                Creá un bot con @BotFather y poné su token en <code>TELEGRAM_BOT_TOKEN</code> del servidor. Para aprobar publicaciones desde Telegram
                sumá <code>TELEGRAM_ALLOWED_CHAT_IDS</code> y <code>TELEGRAM_ALLOWED_USER_IDS</code>.
              </p>
            )}
          </div>

          <form
            className="panel cred-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!code.trim()) return;
              act(
                api.telegram.approve(code.trim()).then(() => setCode("")),
                "Cuenta aprobada: ya puede conversar",
              );
            }}
          >
            <div className="field">
              <label htmlFor="tg-code">Código de emparejamiento</label>
              <div className="field-input">
                <input
                  id="tg-code"
                  placeholder="ABCD-2345"
                  value={code}
                  maxLength={12}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button className="btn primary" disabled={busy || !code.trim()}>
                  Aprobar
                </button>
              </div>
              <small className="muted">Es el que el bot le muestra a quien le escribe por primera vez. Aprobá solo códigos de personas que conocés.</small>
            </div>
          </form>

          {state.requests.length > 0 && (
            <div className="org-group">
              <h3>Esperando aprobación</h3>
              <ul className="org-list">
                {state.requests.map((r) => (
                  <li key={r.code}>
                    <div className="org-main">
                      <b>
                        {r.name}
                        {r.username ? ` (@${r.username})` : ""}
                      </b>
                      <span className="muted">
                        Código {r.display} · vence {new Date(r.expiresAt).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                    <button type="button" className="btn ghost sm" disabled={busy} onClick={() => act(api.telegram.approve(r.code), "Cuenta aprobada: ya puede conversar")}>
                      Aprobar
                    </button>
                    <button type="button" className="btn ghost sm danger" disabled={busy} onClick={() => act(api.telegram.reject(r.code), "Solicitud descartada")}>
                      Descartar
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="org-group">
            <h3>Pueden conversar</h3>
            {state.paired.length === 0 ? (
              <p className="muted">Nadie emparejado todavía. Los usuarios de TELEGRAM_ALLOWED_USER_IDS conversan sin código.</p>
            ) : (
              <ul className="org-list">
                {state.paired.map((p) => (
                  <li key={p.userId}>
                    <div className="org-main">
                      <b>
                        {p.name}
                        {p.username ? ` (@${p.username})` : ""}
                      </b>
                      <span className="muted">Desde {new Date(p.pairedAt).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" })}</span>
                    </div>
                    <button
                      type="button"
                      className="btn ghost sm danger"
                      disabled={busy}
                      onClick={() => window.confirm(`¿Quitar a ${p.name}? Va a necesitar un código nuevo para volver a conversar.`) && act(api.telegram.revoke(p.userId), "Cuenta quitada")}
                    >
                      Quitar
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
