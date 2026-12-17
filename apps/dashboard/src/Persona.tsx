import { useCallback, useEffect, useState, type ReactNode } from "react";
import { personaApi, type Persona } from "./api";
import { ErrorNote, Loading } from "./ui";
import type { Props } from "./persona/common";

/** Carga el perfil formal una vez para las pestañas que lo usan. */
export function usePersona() {
  const [persona, setPersona] = useState<Persona | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError(null);
    personaApi
      .get()
      .then((r) => setPersona(r.persona))
      .catch((e: Error) => setError(e));
  }, [attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { persona, setPersona, error, retry };
}

export function PersonaGate({ children }: { children: (p: Props["persona"], set: Props["setPersona"]) => ReactNode }) {
  const { persona, setPersona, error, retry } = usePersona();
  if (error) return <ErrorNote error={error} onRetry={retry} />;
  if (!persona) return <Loading label="Cargando tu perfil" />;
  return <>{children(persona, setPersona)}</>;
}
