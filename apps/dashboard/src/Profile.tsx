import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { ArrowDown, ArrowUp, Check, Copy, FileText, Film, Image, PenLine, Plus, Save, Trash2, type LucideIcon } from "lucide-react";

import { api, ApiError, type MediaAsset, type MediaKind, type Profile, type ProfileFieldName, type ProfileSuggestion } from "./api";
import { PersonaGate } from "./Persona";
import { FormalProfileTab } from "./persona/FormalProfileTab";
import { PlanTab } from "./persona/PlanTab";
import { SourcesTab } from "./persona/SourcesTab";
import { BrandMark, Empty, Loading, PageHeader, Pill, type ToastFn } from "./ui";

const PROFILE_TABS = [
  ["formal", "Perfil formal"],
  ["fuentes", "Fuentes públicas"],
  ["plan", "Plan editorial"],
  ["datos", "Datos y materiales"],
] as const;

/**
 * Perfil: lo que el asistente sabe de ti (perfil formal con fuentes), de dónde
 * lo sacó (CV e información pública) y cómo lo usa (plan editorial).
 */
export function ProfileView({ tab, toast }: { tab: string; toast: ToastFn }) {
  const current = PROFILE_TABS.some(([id]) => id === tab) ? tab : "formal";
  return (
    <div className="page narrow" data-view="perfil">
      <PageHeader
        title="Perfil"
        lede="Tu CV y tu información pública se convierten en un perfil formal que guía cada borrador. Tú corriges, borras y apruebas."
        action={<BrandMark size={36} />}
      />
      <nav className="tabs scroll-x" aria-label="Secciones del perfil">
        {PROFILE_TABS.map(([id, label]) => (
          <a key={id} href={`#/perfil/${id}`} className={current === id ? "on" : ""} aria-current={current === id ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {current === "datos" ? (
        <MaterialsView toast={toast} />
      ) : (
        <PersonaGate>
          {(persona, setPersona) =>
            current === "fuentes" ? (
              <SourcesTab toast={toast} persona={persona} setPersona={setPersona} />
            ) : current === "plan" ? (
              <PlanTab toast={toast} persona={persona} setPersona={setPersona} />
            ) : (
              <FormalProfileTab toast={toast} persona={persona} setPersona={setPersona} />
            )
          }
        </PersonaGate>
      )}
    </div>
  );
}

const MEDIA_KIND_LABEL: Record<MediaKind, string> = { cv: "CV", profile_photo: "Foto de perfil", post_image: "Imagen para post", post_video: "Video para post" };
const MEDIA_KIND_ICON: Record<MediaKind, LucideIcon> = { cv: FileText, profile_photo: Image, post_image: Image, post_video: Film };
const FIELD_LABEL: Record<ProfileFieldName, string> = {
  name: "Nombre",
  headline: "Titular",
  about: "Acerca de",
  location: "Ubicación",
  skills: "Habilidades",
  links: "Enlaces",
  experience: "Experiencia",
  topics: "Temas",
  tone: "Tono",
};
const SEVERITY_LABEL: Record<ProfileSuggestion["severity"], string> = { missing: "Falta", improve: "Mejorar" };
const SUGGESTION_ICON: Record<ProfileSuggestion["severity"], LucideIcon> = { missing: ArrowDown, improve: ArrowUp };

function SuggestionSeverityIcon({ severity, className, ...props }: { severity: ProfileSuggestion["severity"]; className?: string; [k: string]: unknown }) {
  const Icon = SUGGESTION_ICON[severity];
  return <Icon size={14} className={className} {...props} />;
}

function MediaDropzone({
  kind,
  label,
  accept,
  uploading,
  onUpload,
}: {
  kind: MediaKind;
  label: string;
  accept: string;
  uploading: boolean;
  onUpload: (kind: MediaKind, file: File) => void | Promise<void>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <label className="dropzone">
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void onUpload(kind, file);
          e.target.value = "";
        }}
      />
      {uploading ? <Loading /> : <Plus size={28} className="dropzone-icon" aria-hidden="true" />}
      <span>{label}</span>
      <small>{accept}</small>
    </label>
  );
}

function MaterialsView({ toast }: { toast: ToastFn }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [suggestions, setSuggestions] = useState<ProfileSuggestion[]>([]);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<ProfileFieldName | null>(null);
  const [desiredSaving, setDesiredSaving] = useState(false);
  const [uploadingKind, setUploadingKind] = useState<MediaKind | null>(null);
  const [editField, setEditField] = useState<ProfileFieldName | null>(null);
  const [editValue, setEditValue] = useState("");
  const [desiredValues, setDesiredValues] = useState<Partial<Record<string, string>>>({});
  const [objectUrls, setObjectUrls] = useState<Record<string, string>>({});
  const objectUrlsRef = useRef<Record<string, string>>({});

  const replaceBlobUrls = useCallback((next: Record<string, string>) => {
    Object.values(objectUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
    objectUrlsRef.current = next;
    setObjectUrls(next);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [p, m] = await Promise.all([api.profile.get(), api.media.list()]);
      setProfile(p.profile);
      setSuggestions(p.suggestions);
      setMedia(m.assets);
      const urls: Record<string, string> = {};
      for (const asset of m.assets) {
        if (asset.kind === "profile_photo" || asset.kind === "post_image") {
          const blob = await api.media.blob(asset.id);
          urls[asset.id] = URL.createObjectURL(blob);
        }
      }
      replaceBlobUrls(urls);
    } catch {
      toast("No se pudo cargar el perfil", { tone: "error" });
    } finally {
      setLoading(false);
    }
  }, [toast, replaceBlobUrls]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(
    () => () => {
      Object.values(objectUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );

  async function handleUpload(kind: MediaKind, file: File) {
    if (uploadingKind) return;
    setUploadingKind(kind);
    try {
      const asset = await api.media.upload(kind, file);
      setMedia((prev) => [asset, ...prev]);
      if (kind === "profile_photo" || kind === "post_image") {
        const blob = await api.media.blob(asset.id);
        const url = URL.createObjectURL(blob);
        objectUrlsRef.current = { ...objectUrlsRef.current, [asset.id]: url };
        setObjectUrls((prev) => ({ ...prev, [asset.id]: url }));
      }
      toast(`Subido: ${asset.filename}`);
      if (kind === "cv") {
        const data = await api.profile.importCv(asset.id);
        setProfile(data.profile);
        setSuggestions(data.suggestions);
        toast("CV importado. Arma tu perfil formal en la pestaña Perfil formal.", { tone: "ok" });
      }
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Error al subir", { tone: "error" });
    } finally {
      setUploadingKind(null);
    }
  }



  async function handleDeleteMedia(id: string) {
    try {
      await api.media.remove(id);
      setMedia((prev) => prev.filter((m) => m.id !== id));
      const removed = objectUrlsRef.current[id];
      if (removed) URL.revokeObjectURL(removed);
      const nxt = { ...objectUrlsRef.current };
      delete nxt[id];
      objectUrlsRef.current = nxt;
      setObjectUrls(nxt);
      toast("Archivo borrado");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Error al borrar", { tone: "error" });
    }
  }

  async function handleImportCv(assetId: string) {
    try {
      const data = await api.profile.importCv(assetId);
      setProfile(data.profile);
      setSuggestions(data.suggestions);
      toast("CV importado y analizado", { tone: "ok" });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Error al importar", { tone: "error" });
    }
  }

  function startEdit(field: ProfileFieldName) {
    if (!profile) return;
    setEditField(field);
    setEditValue(profile[field].value);
  }

  async function saveField(field: ProfileFieldName, value?: string) {
    if (!profile) return;
    setSaving(field);
    try {
      const res = await api.profile.save({ [field]: (value ?? editValue).trim() });
      setProfile(res.profile);
      setSuggestions(res.suggestions);
      setEditField(null);
      toast(`${FIELD_LABEL[field]} guardado`, { tone: "ok" });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Error al guardar", { tone: "error" });
    } finally {
      setSaving(null);
    }
  }

  async function saveDesired() {
    setDesiredSaving(true);
    try {
      const res = await api.profile.saveDesired(desiredValues);
      setProfile(res.profile);
      setSuggestions(res.suggestions);
      setDesiredValues({});
      toast("Perfil deseado actualizado", { tone: "ok" });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Error al guardar", { tone: "error" });
    } finally {
      setDesiredSaving(false);
    }
  }

  function handleDesiredChange(field: string, value: string) {
    setDesiredValues((prev) => ({ ...prev, [field]: value }));
  }

  async function applySuggestion(s: ProfileSuggestion) {
    await saveField(s.field, s.after);
  }

  async function copyToClipboard(text: string) {
    await navigator.clipboard.writeText(text);
    toast("Copiado al portapapeles", { tone: "ok" });
  }

  const cvAssets = media.filter((m) => m.kind === "cv");
  const photoAssets = media.filter((m) => m.kind === "profile_photo");
  const postImageAssets = media.filter((m) => m.kind === "post_image");
  const postVideoAssets = media.filter((m) => m.kind === "post_video");

  const mediaList = (assets: MediaAsset[], kind: MediaKind, actions?: React.ReactNode) => {
    const KindIcon = MEDIA_KIND_ICON[kind];
    return (
      <div className="media-grid">
        {assets.length === 0 && <Empty title={`No hay ${MEDIA_KIND_LABEL[kind].toLowerCase()}s subidos`}>Súbelos con el botón de arriba.</Empty>}
        {assets.map((asset) => (
          <article key={asset.id} className="media-card panel">
            <header className="media-card-h">
              <KindIcon size={18} className="media-kind-icon" aria-hidden="true" />
              <span className="media-filename" title={asset.filename}>{asset.filename}</span>
              <span className="media-meta">
                <Pill tone="mute">{MEDIA_KIND_LABEL[kind]}</Pill>
                <small>{(asset.size / 1024).toFixed(1)} KB</small>
                <small>{new Date(asset.createdAt).toLocaleDateString()}</small>
              </span>
            </header>
            {asset.kind === "profile_photo" || asset.kind === "post_image" ? (
              <div className="media-thumb">
                {objectUrls[asset.id] ? (
                  <img src={objectUrls[asset.id]} alt={asset.filename} loading="lazy" />
                ) : (
                  <Loading />
                )}
              </div>
            ) : null}
            <footer className="media-card-f">
              {kind === "cv" && (
                <button className="btn ghost" onClick={() => handleImportCv(asset.id)}>
                  <ArrowDown size={14} /> Usar este CV
                </button>
              )}
              {actions}
              <button className="btn ghost danger" onClick={() => handleDeleteMedia(asset.id)} title="Borrar">
                <Trash2 size={14} />
              </button>
            </footer>
          </article>
        ))}
      </div>
    );
  };

  const profileField = (field: ProfileFieldName) => {
    if (!profile) return null;
    const p = profile[field];
    const isEditing = editField === field;
    const isManual = p.source === "manual";
    const isCv = p.source === "cv";
    const hasValue = p.value.trim() !== "";

    return (
      <div className="profile-field panel" data-field={field}>
        <header className="field-h">
          <label className="field-label">{FIELD_LABEL[field]}</label>
          <div className="field-badges">
            {p.updatedAt !== new Date(0).toISOString() && (
              <Pill tone={isManual ? "info" : isCv ? "ok" : "mute"}>{p.source === "manual" ? "manual" : p.source === "cv" ? "del CV" : p.source}</Pill>
            )}
            <small className="field-date">{p.updatedAt !== new Date(0).toISOString() ? new Date(p.updatedAt).toLocaleString() : "—"}</small>
            {hasValue && (
              <button className="btn ghost danger" onClick={() => saveField(field, "")} title="Borrar este dato">
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </header>
        {isEditing ? (
          <form onSubmit={(_e) => { _e.preventDefault(); void saveField(field); }} className="field-edit">
            <textarea
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              placeholder={`Escribe tu ${FIELD_LABEL[field].toLowerCase()}`}
              rows={field === "about" || field === "experience" ? 4 : 1}
              autoFocus
            />
            <div className="field-edit-actions">
              <button type="button" className="btn ghost" onClick={() => setEditField(null)}>Cancelar</button>
              <button type="submit" className="btn primary" disabled={saving === field}>
                <Save size={14} />
              </button>
            </div>
          </form>
        ) : (
          <div className="field-value" onClick={() => startEdit(field)}>
            <pre>{p.value || "—"}</pre>
            <PenLine size={14} className="edit-hint" aria-hidden="true" />
          </div>
        )}
      </div>
    );
  };

  const suggestionCard = (s: ProfileSuggestion) => (
    <article className="suggestion panel">
      <header className="suggestion-h">
        <span className="suggestion-label">{FIELD_LABEL[s.field]}</span>
        <Pill tone={s.severity === "missing" ? "warn" : "info"}>{SEVERITY_LABEL[s.severity]}</Pill>
      </header>
      <p className="suggestion-reason">{s.reason}</p>
      <div className="suggestion-compare">
        <div className="suggestion-col before">
          <SuggestionSeverityIcon severity={s.severity} className="suggestion-col-icon" aria-hidden="true" />
          <span className="suggestion-col-label">Antes</span>
          <pre className="suggestion-col-value">{s.before || "—"}</pre>
        </div>
        <div className="suggestion-col after">
          <Check size={14} className="suggestion-col-icon ok" aria-hidden="true" />
          <span className="suggestion-col-label">Cómo quedaría</span>
          <pre className="suggestion-col-value">{s.after}</pre>
        </div>
      </div>
      <footer className="suggestion-f">
        <button className="btn ghost" onClick={() => copyToClipboard(s.after)}>
          <Copy size={14} /> Copiar
        </button>
        <button className="btn primary" onClick={() => applySuggestion(s)}>
          <Check size={14} /> Aplicar esta versión
        </button>
      </footer>
    </article>
  );

  const desiredField = (field: string, label: string, placeholder: string, multiline = false) => {
    const Icon = multiline ? FileText : PenLine;
    return (
      <div className="desired-field">
        <label htmlFor={`desired-${field}`} className="field-label">
          <Icon size={14} /> {label}
        </label>
        {multiline ? (
          <textarea
            id={`desired-${field}`}
            value={desiredValues[field] || ""}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => handleDesiredChange(field, e.target.value)}
            placeholder={placeholder}
            rows={3}
          />
        ) : (
          <input
            id={`desired-${field}`}
            value={desiredValues[field] || ""}
            onChange={(e: ChangeEvent<HTMLInputElement>) => handleDesiredChange(field, e.target.value)}
            placeholder={placeholder}
          />
        )}
      </div>
    );
  };

  if (loading) {
    return <Loading label="Cargando perfil" />;
  }

  return (
    <div className="persona">

      {/* Materiales */}
      <section className="sec">
        <h2 className="sec-h">Materiales</h2>
        <div className="materials-upload">
          <div className="materials-row">
            <MediaDropzone kind="cv" label="Subir CV" accept=".pdf,.docx,.txt,.md" uploading={uploadingKind === "cv"} onUpload={handleUpload} />
            <MediaDropzone kind="profile_photo" label="Subir foto de perfil" accept="image/*" uploading={uploadingKind === "profile_photo"} onUpload={handleUpload} />
            <MediaDropzone kind="post_image" label="Subir imagen para post" accept="image/jpeg,image/png" uploading={uploadingKind === "post_image"} onUpload={handleUpload} />
            <MediaDropzone kind="post_video" label="Subir video para TikTok (hasta 64 MB)" accept="video/mp4,video/quicktime,video/webm" uploading={uploadingKind === "post_video"} onUpload={handleUpload} />
          </div>
        </div>

        <div className="materials-list">
          <h3>CVs ({cvAssets.length})</h3>
          {mediaList(cvAssets, "cv", (
            <button className="btn ghost" onClick={() => cvAssets[0] && handleImportCv(cvAssets[0].id)}>
              <ArrowDown size={14} /> Importar
            </button>
          ))}

          <h3>Fotos de perfil ({photoAssets.length})</h3>
          {mediaList(photoAssets, "profile_photo")}

          <h3>Imágenes para posts ({postImageAssets.length})</h3>
          {mediaList(postImageAssets, "post_image")}

          <h3>Videos para posts ({postVideoAssets.length})</h3>
          {mediaList(postVideoAssets, "post_video")}
        </div>
      </section>

      {/* Perfil actual */}
      {profile && (
        <section className="sec">
          <PageHeader title="Perfil actual" lede="Cada dato guarda su fuente (manual, del CV, de LinkedIn) y cuándo se actualizó." action={
            <button className="btn ghost" onClick={() => startEdit("name")}>
              <PenLine size={14} /> Editar todo
            </button>
          } />
          <div className="profile-grid">
            {["name", "headline", "about", "location", "skills", "links", "experience", "topics", "tone"].map((f) => profileField(f as ProfileFieldName))}
          </div>
        </section>
      )}

      {/* Perfil deseado */}
      <section className="sec">
        <PageHeader title="Perfil deseado" lede="Define cómo quieres que te vean en LinkedIn. Estos valores guían las sugerencias." action={
          <button className="btn primary" onClick={saveDesired} disabled={desiredSaving}>
            <Save size={14} /> {desiredSaving ? "Guardando…" : "Guardar metas"}
          </button>
        } />
        <form onSubmit={(e) => { e.preventDefault(); void saveDesired(); }} className="desired-form">
          {desiredField("headline", "Titular", "Ej: Senior Software Architect · Distributed Systems")}
          {desiredField("about", "Acerca de", "Escribe tu resumen profesional...", true)}
          {desiredField("location", "Ubicación", "Ej: Santiago, Chile")}
          {desiredField("skills", "Habilidades (coma separadas)", "Ej: TypeScript, Node.js, Docker, AI Agents")}
          {desiredField("roles", "Palabras clave / roles objetivo", "Ej: Software Architecture, AI Platform")}
          {desiredField("experience", "Experiencia objetivo", "Ej: Lideré migración a microservicios en 2023...", true)}
          {desiredField("topics", "Temas de interés (coma separadas)", "Ej: IA generativa, arquitectura, mentoría")}
          {desiredField("tone", "Tono de voz", "Ej: Profesional cercano, técnico divulgativo")}
        </form>
      </section>

      {/* Sugerencias */}
      <section className="sec">
        <PageHeader title="Sugerencias de mejora" lede="Comparación entre tu perfil actual y el perfil deseado. Cada tarjeta muestra antes / cómo quedaría." />
        {suggestions.length === 0 ? (
          <Empty title="Tu perfil ya coincide con lo que buscas">Carga tu CV y define tu perfil deseado para ver sugerencias.</Empty>
        ) : (
          <div className="suggestions-list">
            {suggestions.map((s) => suggestionCard(s))}
          </div>
        )}
      </section>
    </div>
  );
}