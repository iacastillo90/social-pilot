import { useEffect, useState, type FormEvent } from "react";
import { api, type AppConfig, type MediaAsset } from "../api";
import { NETWORK_LABEL, POST_NETWORKS, textLimit, mediaHint, networkReady, type PostNetwork } from "../networks";
import type { ToastFn } from "../ui";

/* ================= nuevo borrador ================= */

type DraftTarget = PostNetwork | "whatsapp";

/** Un valor por línea, sin líneas vacías. */
export function templateLines(raw: string): string[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function NewDraft({ config, onCreated, onClose, toast }: { config: AppConfig | null; onCreated: () => void; onClose: () => void; toast: ToastFn }) {
  const [target, setTarget] = useState<DraftTarget>("linkedin");
  const [text, setText] = useState("");
  const [to, setTo] = useState("");
  const [useTemplate, setUseTemplate] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateLanguage, setTemplateLanguage] = useState("es");
  const [templateParams, setTemplateParams] = useState("");
  const [visibility, setVisibility] = useState<"PUBLIC" | "CONNECTIONS">("PUBLIC");
  const [imageMediaId, setImageMediaId] = useState<string | null>(null);
  const [videoMediaId, setVideoMediaId] = useState<string | null>(null);
  const [images, setImages] = useState<MediaAsset[]>([]);
  const [videos, setVideos] = useState<MediaAsset[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.media
      .list("post_image")
      .then((r) => setImages(r.assets))
      .catch(() => setImages([]));
    api.media
      .list("post_video")
      .then((r) => setVideos(r.assets))
      .catch(() => setVideos([]));
  }, []);

  const limit = textLimit(target, Boolean(imageMediaId));
  const isMessage = target === "whatsapp";
  const hint = isMessage ? undefined : mediaHint(target);
  const missingMedia = (target === "instagram" && !imageMediaId) || (target === "tiktok" && !videoMediaId);
  const asTemplate = isMessage && useTemplate;
  const missingContent = asTemplate ? !templateName.trim() || !templateLanguage.trim() : !text.trim();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (isMessage) {
        await api.createMessage(
          to.trim(),
          asTemplate
            ? { template: { name: templateName.trim(), language: templateLanguage.trim(), params: templateLines(templateParams) } }
            : { text: text.trim() },
        );
      } else {
        await api.createPost({
          text: text.trim(),
          visibility,
          ...(target !== "linkedin" ? { network: target } : {}),
          ...(target !== "tiktok" && imageMediaId ? { imageMediaId } : {}),
          ...(target === "tiktok" && videoMediaId ? { videoMediaId } : {}),
        });
      }
      setText("");
      onCreated();
      onClose();
      toast(isMessage ? "Mensaje agregado a tu bandeja" : "Publicación agregada a tu bandeja");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel draft-form" onSubmit={submit}>
      <div className="draft-row">
        <label htmlFor="draft-text">
          <b>{isMessage ? "Escribe un mensaje" : "Escribe una publicación"}</b>
        </label>
        <span className="grow" />
        <label className="sr" htmlFor="draft-network">Red</label>
        <select id="draft-network" value={target} onChange={(e) => setTarget(e.target.value as DraftTarget)}>
          {[...POST_NETWORKS, "whatsapp" as const].map((n) => (
            <option key={n} value={n}>
              {NETWORK_LABEL[n]}
              {networkReady(config, n) ? "" : " (sin conectar)"}
            </option>
          ))}
        </select>
      </div>
      {isMessage && (
        <>
          <label className="sr" htmlFor="draft-to">Número de WhatsApp</label>
          <input
            id="draft-to"
            inputMode="tel"
            value={to}
            placeholder="Número con código de país, por ejemplo +56 9 1234 5678"
            onChange={(e) => setTo(e.target.value)}
            required
          />
        </>
      )}
      {isMessage && (
        <label className="draft-check">
          <input type="checkbox" checked={useTemplate} onChange={(e) => setUseTemplate(e.target.checked)} />
          Usar una plantilla aprobada (hace falta si pasaron más de 24 horas desde su último mensaje)
        </label>
      )}
      {asTemplate ? (
        <div className="draft-template">
          <label htmlFor="draft-template-name">Plantilla</label>
          <input
            id="draft-template-name"
            value={templateName}
            placeholder="nombre en WhatsApp Manager, por ejemplo seguimiento_pedido"
            onChange={(e) => setTemplateName(e.target.value)}
            spellCheck={false}
            required
          />
          <label htmlFor="draft-template-language">Idioma</label>
          <input id="draft-template-language" value={templateLanguage} placeholder="es" onChange={(e) => setTemplateLanguage(e.target.value)} required />
          <label htmlFor="draft-template-params">Valores, uno por línea, en el orden de {"{{1}}"}, {"{{2}}"}…</label>
          <textarea id="draft-template-params" rows={3} value={templateParams} onChange={(e) => setTemplateParams(e.target.value)} />
        </div>
      ) : (
        <textarea
          id="draft-text"
          value={text}
          maxLength={limit}
          rows={5}
          placeholder={isMessage ? "¿Qué quieres decir?" : "¿Qué quieres contar hoy?"}
          onChange={(e) => setText(e.target.value)}
          autoFocus
          required
        />
      )}
      <div className="draft-row">
        {target === "linkedin" && (
          <select value={visibility} onChange={(e) => setVisibility(e.target.value as "PUBLIC" | "CONNECTIONS")} aria-label="Quién la ve">
            <option value="PUBLIC">Visible para todos</option>
            <option value="CONNECTIONS">Solo tus contactos</option>
          </select>
        )}
        {!isMessage && target !== "tiktok" && (
          <>
            <label className="sr" htmlFor="draft-image">Imagen</label>
            <select id="draft-image" value={imageMediaId ?? ""} onChange={(e) => setImageMediaId(e.target.value || null)} disabled={images.length === 0}>
              <option value="">{images.length === 0 ? "Sin imágenes subidas" : target === "instagram" ? "Elige una imagen" : "Sin imagen"}</option>
              {images.map((img) => (
                <option key={img.id} value={img.id}>{img.filename}</option>
              ))}
            </select>
          </>
        )}
        {target === "tiktok" && (
          <>
            <label className="sr" htmlFor="draft-video">Video</label>
            <select id="draft-video" value={videoMediaId ?? ""} onChange={(e) => setVideoMediaId(e.target.value || null)} disabled={videos.length === 0}>
              <option value="">{videos.length === 0 ? "Sin videos subidos" : "Elige un video"}</option>
              {videos.map((v) => (
                <option key={v.id} value={v.id}>{v.filename}</option>
              ))}
            </select>
          </>
        )}
        {!asTemplate && (
          <small className="muted num">
            {text.length} / {limit}
          </small>
        )}
        <span className="grow" />
        <button type="button" className="btn ghost" onClick={onClose}>Cancelar</button>
        <button className="btn primary" disabled={busy || missingContent || missingMedia || (!asTemplate && text.length > limit) || (isMessage && !to.trim())}>
          {busy ? "Agregando…" : "Agregar a la bandeja"}
        </button>
      </div>
      {hint && missingMedia && (
        <p className="muted">
          {hint} Súbela en <a className="link" href="#/perfil">Perfil</a>, sección Materiales.
        </p>
      )}
      {error && <p className="form-err">{error}</p>}
    </form>
  );
}
