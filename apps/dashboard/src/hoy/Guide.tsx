import { CircleCheck, Circle } from "lucide-react";
import type { AppConfig } from "../api";

/* ================= primera vez ================= */

export const GUIDE_KEY = "social-pilot.guide-hidden";

export function readGuideHidden(): boolean {
  try {
    return localStorage.getItem(GUIDE_KEY) === "1";
  } catch {
    return false;
  }
}

export function guideSteps(config: AppConfig | null, name: string, decidedOnce: boolean) {
  return [
    { done: Boolean(name), label: "Dinos tu nombre", hint: "Para saludarte y firmar tus aprobaciones.", href: "#/ajustes/general" },
    { done: Boolean(config?.publishingEnabled), label: "Conecta LinkedIn", hint: "Para publicar lo que apruebes.", href: "#/ajustes/conexiones" },
    { done: Boolean(config?.assistantConfigured), label: "Elige el asistente", hint: "El servicio que redacta por ti.", href: "#/ajustes/asistente" },
    { done: decidedOnce, label: "Revisa tu primera publicación", hint: "Apruébala, edítala o recházala aquí abajo.", href: undefined },
  ];
}

export function Guide({ steps, onHide }: { steps: ReturnType<typeof guideSteps>; onHide: () => void }) {
  const done = steps.filter((s) => s.done).length;
  return (
    <section className="panel guide" aria-label="Primeros pasos">
      <div className="guide-h">
        <div>
          <h2>Primeros pasos</h2>
          <small className="muted">
            {done} de {steps.length} listos
          </small>
        </div>
        <button className="link" onClick={onHide}>
          Ocultar
        </button>
      </div>
      <span className="track" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done} aria-label="Primeros pasos">
        <i className="soft" style={{ width: `${(done / steps.length) * 100}%` }} />
      </span>
      <ol className="steps">
        {steps.map((s) => (
          <li key={s.label} className={s.done ? "done" : ""}>
            {s.done ? <CircleCheck size={18} aria-hidden="true" /> : <Circle size={18} aria-hidden="true" />}
            <span>
              {s.href && !s.done ? <a href={s.href}>{s.label}</a> : <b>{s.label}</b>}
              <small>{s.done ? "Listo" : s.hint}</small>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
