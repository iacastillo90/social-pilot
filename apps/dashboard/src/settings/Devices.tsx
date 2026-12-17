import { useEffect, useState } from "react";
import { ErrorNote } from "../ui";
import { api, type VoiceDevice } from "../api";

/** Dispositivos de voz (ESP32-S3): cada uno con su token, que se muestra una sola vez. */
export function DevicesTab({ toast }: { toast: (t: string) => void }) {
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
