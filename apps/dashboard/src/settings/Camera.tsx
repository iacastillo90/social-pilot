import { useEffect, useRef, useState } from "react";

import { getName } from "../api";
import { attachCamera, cameraError, closeCamera, openCamera } from "../camera/camera";
import { loadFaceEngine } from "../camera/face-engine";
import { addPerson, FACE_SAMPLES, faceDistance, loadGreeting, loadPeople, MATCH_DISTANCE, onFacesChange, removePerson, saveGreeting, type Descriptor } from "../camera/faces";

const SAMPLE_EVERY_MS = 600;

/** Registra una cara: cinco muestras seguidas de la misma y única persona frente a la cámara. */
function Enroll({ onDone, onCancel, toast }: { onDone: () => void; onCancel: () => void; toast: (t: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [name, setName] = useState(() => (loadPeople().length ? "" : getName()));
  const [consent, setConsent] = useState(false);
  const [running, setRunning] = useState(false);
  const [count, setCount] = useState(0);
  const [hint, setHint] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!running) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    let samples: Descriptor[] = [];
    setHint("Preparando la cámara…");

    const finish = (message: string) => {
      if (stopped) return;
      setError(message);
      setRunning(false);
    };

    void (async () => {
      try {
        const engine = await loadFaceEngine();
        if (stopped) return;
        const opened = await openCamera({ width: 640, height: 480 });
        const video = videoRef.current;
        if (stopped || !video) return closeCamera(opened);
        stream = opened;
        await attachCamera(video, opened);

        const sample = async (): Promise<void> => {
          try {
            const faces = await engine.detect(video);
            if (stopped) return;
            const [face] = faces;
            if (!face) setHint("No veo ninguna cara. Acércate y busca buena luz.");
            else if (faces.length > 1) setHint("Hay más de una cara. Tiene que verse solo la que vas a registrar.");
            else {
              // Si cambió la persona a mitad de camino, se empieza de nuevo con la de ahora.
              if (samples[0] && faceDistance(samples[0], face) > MATCH_DISTANCE) samples = [];
              samples.push(face);
              setCount(samples.length);
              setHint("Gira un poco la cabeza, despacio.");
            }
            if (samples.length >= FACE_SAMPLES) {
              addPerson(name, samples);
              toast(`Listo, ya reconozco a ${name.trim()}`);
              onDone();
              return;
            }
            timer = window.setTimeout(() => void sample(), SAMPLE_EVERY_MS);
          } catch (e) {
            finish(cameraError(e));
          }
        };
        await sample();
      } catch (e) {
        finish(cameraError(e));
      }
    })();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      closeCamera(stream);
    };
    // El nombre no cambia mientras corre: el campo está deshabilitado.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  return (
    <form
      className="panel cred-form"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        setCount(0);
        setRunning(true);
      }}
    >
      <div className="field">
        <label htmlFor="face-name">Nombre</label>
        <input id="face-name" value={name} maxLength={60} disabled={running} onChange={(e) => setName(e.target.value)} />
      </div>
      <label className="check">
        <input type="checkbox" checked={consent} disabled={running} onChange={(e) => setConsent(e.target.checked)} />
        Es mi cara, o esa persona me dio permiso para registrarla
      </label>
      {running && (
        <div className="cam-shot">
          <video ref={videoRef} muted playsInline aria-label="Lo que ve la cámara" />
          <p role="status">
            {count} de {FACE_SAMPLES}. {hint}
          </p>
        </div>
      )}
      {error && (
        <p className="form-err" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button className="btn primary" disabled={running || !consent || !name.trim()}>
          Registrar con la cámara
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

export function CameraTab({ toast }: { toast: (t: string) => void }) {
  const [people, setPeople] = useState(loadPeople);
  const [greeting, setGreeting] = useState(loadGreeting);
  const [enrolling, setEnrolling] = useState(false);

  useEffect(
    () =>
      onFacesChange(() => {
        setPeople(loadPeople());
        setGreeting(loadGreeting());
      }),
    [],
  );

  return (
    <section className="settings-block">
      <div className="sec-h">
        <h2>Saludo por cara</h2>
        <p className="muted">
          Social Pilot te saluda por tu nombre cuando te ve. Las caras se reconocen y se guardan solo en este navegador: no van a internet ni al modelo de IA.
        </p>
      </div>

      <div className="panel cred-form">
        <label className="check">
          <input
            type="checkbox"
            checked={greeting.enabled}
            disabled={!people.length}
            onChange={(e) => saveGreeting({ ...greeting, enabled: e.target.checked })}
          />
          Saludarme cuando me vea
        </label>
        <p className="fine">
          {people.length
            ? "Mientras esté encendido, la cámara queda abierta con el panel a la vista y verás un aviso para apagarla. Al cambiar de pestaña se cierra."
            : "Primero registra una cara."}
        </p>
        <label className="check">
          <input type="checkbox" checked={greeting.speak} onChange={(e) => saveGreeting({ ...greeting, speak: e.target.checked })} />
          Decirlo también en voz alta
        </label>
        <p className="fine">Usa una voz en español instalada en tu equipo. Si no hay, el saludo sale solo en pantalla.</p>
      </div>

      {people.length > 0 && (
        <div className="panel">
          <ul className="org-list">
            {people.map((person) => (
              <li key={person.id}>
                <div className="org-main">
                  <b>{person.name}</b>
                  <span className="muted">Registrada el {new Date(person.createdAt).toLocaleDateString("es")}</span>
                </div>
                <button
                  type="button"
                  className="btn ghost sm danger"
                  aria-label={`Borrar la cara de ${person.name}`}
                  onClick={() => {
                    removePerson(person.id);
                    toast("Cara borrada");
                  }}
                >
                  Borrar
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {enrolling ? (
        <Enroll toast={toast} onDone={() => setEnrolling(false)} onCancel={() => setEnrolling(false)} />
      ) : (
        <div>
          <button type="button" className="btn primary" onClick={() => setEnrolling(true)}>
            Registrar una cara
          </button>
        </div>
      )}
      <p className="fine">
        Solo sirve para saludar. Se puede engañar con una foto, así que nunca aprueba publicaciones, no abre cerraduras y no reemplaza tu clave de acceso.
      </p>
    </section>
  );
}
