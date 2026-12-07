import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";

export type Tone = "mute" | "ok" | "warn" | "bad" | "info" | "person" | "live";

export function Pill({ tone = "mute", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`pill ${tone}`}>{children}</span>;
}

/** Marca de Social Pilot: cuatro franjas, como la huella de una publicación. */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" className="brand-mark">
      <rect x="2" y="4" width="5" height="20" rx="2" fill="var(--brand)" />
      <rect x="9" y="8" width="5" height="16" rx="2" fill="var(--info)" />
      <rect x="16" y="2" width="5" height="22" rx="2" fill="var(--ok)" />
      <rect x="23" y="11" width="3" height="13" rx="1.5" fill="var(--person)" />
    </svg>
  );
}

/**
 * Huella visual del hash SHA-256: 16 celdas derivadas de los primeros bytes. Si el
 * texto cambia, la huella cambia y salta a la vista.
 */
export function Fingerprint({ hash }: { hash: string }) {
  const cells = useMemo(
    () => Array.from({ length: 16 }, (_, i) => parseInt(hash.slice(i * 2, i * 2 + 2), 16)),
    [hash],
  );
  return (
    <span className="fingerprint" title={`Huella SHA-256 ${hash}`}>
      <span className="fp-cells" aria-hidden="true">
        {cells.map((byte, i) => (
          <i key={i} style={{ background: `hsl(${Math.round((byte / 255) * 360)} 42% ${i % 2 ? 40 : 56}%)` }} />
        ))}
      </span>
      <code className="num">{hash.slice(0, 12)}</code>
    </span>
  );
}

type Theme = "light" | "dark" | "system";

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return (localStorage.getItem("social-pilot.theme") as Theme) || "system";
    } catch {
      return "system";
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("social-pilot.theme", theme);
    } catch {
      /* almacenamiento no disponible */
    }
  }, [theme]);
  return [theme, setTheme];
}

const THEMES: [Theme, typeof Sun, string][] = [
  ["light", Sun, "Claro"],
  ["dark", Moon, "Oscuro"],
  ["system", Monitor, "Sistema"],
];

export function ThemeToggle({ theme, setTheme }: { theme: Theme; setTheme: (t: Theme) => void }) {
  return (
    <div className="seg-theme" role="radiogroup" aria-label="Tema">
      {THEMES.map(([k, Icon, label]) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={theme === k}
          className={theme === k ? "on" : ""}
          onClick={() => setTheme(k)}
          title={label}
        >
          <Icon size={15} strokeWidth={1.75} />
          <span className="sr">{label}</span>
        </button>
      ))}
    </div>
  );
}

type Toast = { id: string; text: string; leaving?: boolean };

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toast = useCallback((text: string) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t.slice(-2), { id, text }]);
    window.setTimeout(() => setToasts((t) => t.map((x) => (x.id === id ? { ...x, leaving: true } : x))), 3400);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3600);
  }, []);
  const view = (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast" data-leaving={t.leaving || undefined}>
          <Check size={15} strokeWidth={2.25} /> {t.text}
        </div>
      ))}
    </div>
  );
  return { toast, view };
}

/** Carga periódica: se refresca cada 10 s y al llamar reload(). */
export function useLoad<T>(load: () => Promise<T>, refreshMs = 10000) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(async () => {
    try {
      setData(await loadRef.current());
      setError(null);
    } catch (e) {
      setError(e as Error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    const t = window.setInterval(() => void reload(), refreshMs);
    return () => window.clearInterval(t);
  }, [reload, refreshMs]);

  return { data, error, loading, reload };
}

export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <b>{title}</b>
      <p>{children}</p>
      {action}
    </div>
  );
}

/** Error de carga con salida: siempre ofrece reintentar. */
export function ErrorNote({ error, onRetry }: { error: Error | null; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div className="load-err" role="alert">
      <span>No se pudo cargar. {error.message}</span>
      {onRetry && (
        <button type="button" className="btn ghost sm" onClick={onRetry}>
          Reintentar
        </button>
      )}
    </div>
  );
}

/** Esqueleto mientras llega la primera respuesta, para que la vista nunca quede en blanco. */
export function Loading({ label = "Cargando" }: { label?: string }) {
  return (
    <div className="skel" role="status" aria-label={label}>
      <i className="h" />
      <i />
      <i />
      <i className="b" />
    </div>
  );
}



export function PageHeader({ title, lede, action, date }: { title: string; lede?: ReactNode; action?: ReactNode; date?: boolean }) {
  return (
    <header className="ph">
      <div>
        {date && (
          <p className="date">{new Date().toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" })}</p>
        )}
        <h1>{title}</h1>
        {lede && <p className="lede">{lede}</p>}
      </div>
      {action}
    </header>
  );
}

export { formatDate, formatDay, isExpiringSoon, personName, timeLeft } from "./format";
