import { useEffect, useState } from "react";
import { Camera, CameraOff } from "lucide-react";

import type { ToastFn } from "../ui";
import { attachCamera, cameraError, closeCamera, openCamera } from "./camera";
import { loadFaceEngine } from "./face-engine";
import { greetingText, Greeter, loadGreeting, loadPeople, loadSeen, matchFace, onFacesChange, saveGreeting, saveSeen, type Person } from "./faces";

/** Cada cuánto mira: seguido mientras espera a alguien, más espaciado cuando ya lo reconoció. */
const LOOKING_MS = 1_500;
const RECOGNIZED_MS = 10_000;

export type GreetingStatus = "off" | "starting" | "on" | "paused";

/**
 * Lee el saludo en voz alta solo con una voz instalada en el equipo: las voces
 * en línea del navegador mandarían el nombre a otro servidor.
 */
export function speakLocally(text: string): void {
  if (typeof speechSynthesis === "undefined") return;
  const voice = speechSynthesis.getVoices().find((v) => v.localService && v.lang.toLowerCase().startsWith("es"));
  if (!voice) return;
  const speech = new SpeechSynthesisUtterance(text);
  speech.voice = voice;
  speech.lang = voice.lang;
  speechSynthesis.speak(speech);
}

/**
 * Saludo por cara, apagado de fábrica. Mientras está encendido y la pestaña a la
 * vista, la cámara queda abierta; al ocultar la pestaña se cierra de verdad.
 */
export function useFaceGreeting(ready: boolean, toast: ToastFn): GreetingStatus {
  const [status, setStatus] = useState<GreetingStatus>("off");
  const [enabled, setEnabled] = useState(() => loadGreeting().enabled);
  const [visible, setVisible] = useState(() => !document.hidden);

  useEffect(() => onFacesChange(() => setEnabled(loadGreeting().enabled && loadPeople().length > 0)), []);
  useEffect(() => {
    const onVisibility = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (!ready || !enabled || !loadPeople().length) {
      setStatus("off");
      return;
    }
    if (!visible) {
      setStatus("paused");
      return;
    }
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    const video = document.createElement("video");
    const greeter = new Greeter(loadSeen());
    setStatus("starting");
    if (typeof speechSynthesis !== "undefined") speechSynthesis.getVoices(); // La lista se carga aparte: se pide antes de necesitarla.

    const fail = (error: unknown) => {
      if (stopped) return;
      toast(`Apagué el saludo por cara. ${cameraError(error)}`, { tone: "error", ms: 8000 });
      saveGreeting({ ...loadGreeting(), enabled: false });
    };

    const look = async (detect: Awaited<ReturnType<typeof loadFaceEngine>>["detect"]) => {
      try {
        if (!stream?.getVideoTracks().some((track) => track.readyState === "live")) throw new Error("La cámara se desconectó.");
        const people = loadPeople();
        const faces = await detect(video);
        if (stopped) return;
        const present = faces.map((face) => matchFace(face, people)).filter((p): p is Person => p !== null);
        for (const person of greeter.look(present, Date.now())) {
          const text = greetingText(person.name);
          toast(text, { ms: 8000 });
          if (loadGreeting().speak) speakLocally(text);
        }
        if (present.length) saveSeen(greeter.seen);
        // Recién visto una vez: la segunda mirada, que confirma, no espera los 10 segundos.
        const settled = present.length > 0 && present.every((p) => Date.now() - (greeter.seen[p.id] ?? 0) < LOOKING_MS);
        timer = window.setTimeout(() => void look(detect), settled ? RECOGNIZED_MS : LOOKING_MS);
      } catch (error) {
        fail(error);
      }
    };

    void (async () => {
      try {
        const engine = await loadFaceEngine();
        if (stopped) return;
        const opened = await openCamera({ width: 640, height: 480 });
        // Pudo apagarse mientras el navegador pedía permiso: que no quede abierta.
        if (stopped) return closeCamera(opened);
        stream = opened;
        await attachCamera(video, opened);
        if (stopped) return;
        setStatus("on");
        void look(engine.detect);
      } catch (error) {
        fail(error);
      }
    })();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      closeCamera(stream);
      video.srcObject = null;
    };
  }, [ready, enabled, visible, toast]);

  return status;
}

/** Aviso fijo mientras el saludo está encendido, con el botón para apagarlo. */
export function CameraIndicator({ status }: { status: GreetingStatus }) {
  if (status === "off") return null;
  return (
    <div className="cam-on" role="status">
      <Camera size={15} aria-hidden="true" />
      <span>{status === "on" ? "Cámara encendida" : status === "starting" ? "Encendiendo la cámara…" : "Cámara en pausa"}</span>
      <button type="button" className="icon-btn" aria-label="Apagar el saludo por cara" title="Apagar" onClick={() => saveGreeting({ ...loadGreeting(), enabled: false })}>
        <CameraOff size={15} />
      </button>
    </div>
  );
}
