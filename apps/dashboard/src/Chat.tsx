import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp, Camera, CircleAlert, CircleCheck, ExternalLink, LoaderCircle, MessageSquarePlus, Mic, MicOff, Send, ShieldQuestion, Square, Trash2, X } from "lucide-react";

import { api, ApiError, type Action, type ChatMessageView, type ChatRequest, type ChatToolView, type ConversationSummary, type WhatsAppDraft } from "./api";
import { snapPhoto, type Photo } from "./camera/camera";
import { setGreetingByVoice } from "./camera/faces";
import { PhotoCapture } from "./camera/PhotoCapture";
import { applyChatEvent, applyVoiceMessage, EMPTY_CHAT, fromConversation, startTurn, toolLabel, type ChatState } from "./chat-state";
import { deliveryLabel, whatsAppWebCall } from "./networks";
import { ErrorNote, Pill, useLoad, type ToastFn } from "./ui";
import { VoiceClient, type VoiceStatus } from "./voice";
import { whatsappLink, whatsappRecipient } from "./whatsapp";

const VOICE_LABEL: Record<VoiceStatus, string> = {
  off: "",
  connecting: "Conectando el micrófono…",
  idle: "Micrófono listo",
  listening: "Te escucho",
  thinking: "Pensando…",
  speaking: "Hablando… (habla encima para interrumpir)",
};

const SUGGESTIONS = [
  "¿Cuántas publicaciones me quedan hoy?",
  "Escribe un post sobre lo que aprendí esta semana",
  "¿Qué tengo pendiente de aprobar?",
];

/** Lo que se puede pedir hablando con la cámara. */
const VOICE_CAMERA_TIP = 'Prueba a decir: “mira esto, ¿qué es?”, “activa el saludo” o “apaga la cámara”.';

/** Pregunta que se manda si la persona saca una foto y no escribe nada. */
const PHOTO_QUESTION = "¿Qué es esto?";

function go(id: string | null): void {
  window.location.hash = id ? `#/asistente/${id}` : "#/asistente";
}

/**
 * Chat de texto con el asistente. La respuesta llega por SSE mientras se
 * escribe, se ve qué herramientas usa y, cuando una acción pide permiso, la
 * decisión es un botón (o un "sí"/"no" escrito): nunca la toma el modelo.
 */
export function ChatView({ sub, toast, onChanged }: { sub: string; toast: ToastFn; onChanged: () => void }) {
  const [state, setState] = useState<ChatState>(EMPTY_CHAT);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** Id que acaba de crear este mismo turno: al cambiar la URL no hay que recargarlo. */
  const ownIdRef = useRef<string | null>(null);
  const firstFailureRef = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);
  const voiceRef = useRef<VoiceClient | null>(null);
  /** El asistente respondió por voz desde la última recarga del historial (lo no respondido no se guarda). */
  const voiceTurnRef = useRef(false);
  const [voice, setVoice] = useState<VoiceStatus>("off");
  /** Qué pasó con lo último que se dijo: se está pasando a texto, no se entendió, o ya está en el chat. */
  const [hearing, setHearing] = useState<"writing" | "missed" | null>(null);

  const [shooting, setShooting] = useState(false);
  const [photo, setPhoto] = useState<Photo | null>(null);
  /** Foto pedida hablando: "taking" mientras la cámara está abierta y después lo que vio el asistente. */
  const [voicePhoto, setVoicePhoto] = useState<Photo | "taking" | null>(null);

  const list = useLoad(api.chat.list, 15000);
  const actions = useLoad(api.actions, 10000);
  const drafts = useLoad(() => api.drafts("whatsapp_link"), 10000);
  const draftsById = useMemo(() => new Map((drafts.data ?? []).flatMap((d) => (d.kind === "whatsapp_link" ? [[d.id, d] as const] : []))), [drafts.data]);
  const actionsById = useMemo(() => new Map((actions.data ?? []).map((a) => [a.id, a])), [actions.data]);

  const loadConversation = useCallback(async (id: string) => {
    try {
      setState(fromConversation(await api.chat.get(id)));
      setLoadError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        go(null);
        return;
      }
      setLoadError(e as Error);
    }
  }, []);

  useEffect(() => {
    if (sub && sub === ownIdRef.current) return;
    abortRef.current?.abort();
    voiceRef.current?.stop();
    setShooting(false);
    setPhoto(null);
    if (sub) void loadConversation(sub);
    else {
      // El primer mensaje falló y no hay conversación que abrir: el motivo tiene que seguir a la vista.
      const failure = firstFailureRef.current;
      firstFailureRef.current = false;
      setState((s) => (failure ? { ...EMPTY_CHAT, error: s.error } : EMPTY_CHAT));
    }
  }, [sub, loadConversation]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      voiceRef.current?.stop();
    },
    [],
  );

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [state.messages.length, state.draft?.content, state.draft?.tools?.length, state.pending]);

  const send = useCallback(
    async (body: ChatRequest, sent: Photo | null = null) => {
      if (busy) return;
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      setState((s) => startTurn(s, body.message ?? "", Boolean(body.photo)));
      let id = body.conversationId ?? null;
      let failed = false;
      try {
        await api.chat.send(
          body,
          (event) => {
            if (event.type === "conversation" && event.id !== id) {
              id = event.id;
              ownIdRef.current = event.id;
              go(event.id);
            }
            if (event.type === "error") failed = true;
            setState((s) => applyChatEvent(s, event));
          },
          controller.signal,
        );
      } catch (e) {
        failed = true;
        if (!controller.signal.aborted) setState((s) => ({ ...s, draft: null, error: (e as Error).message }));
      } finally {
        setBusy(false);
        abortRef.current = null;
      }
      // Un turno fallido o cortado no se guarda: se recupera lo escrito y se vuelve al historial real.
      if (failed || controller.signal.aborted) {
        if (body.message) setInput(body.message);
        if (sent) setPhoto(sent);
      }
      if (id) {
        const saved = await api.chat.get(id).catch(() => null);
        if (saved) setState((s) => ({ ...fromConversation(saved), error: s.error }));
        else if (failed) {
          firstFailureRef.current = true;
          go(null);
        }
      }
      void list.reload();
      void actions.reload();
      void drafts.reload();
      onChanged();
    },
    [busy, list, actions, drafts, onChanged],
  );

  /** Vuelve al historial guardado (con los borradores y sus ids) después de un turno de voz. */
  const syncAfterVoice = useCallback(
    async (id: string | null) => {
      if (id) {
        const saved = await api.chat.get(id).catch(() => null);
        if (saved) setState((s) => (s.draft ? s : { ...fromConversation(saved), error: s.error }));
      }
      void list.reload();
      void actions.reload();
      void drafts.reload();
      onChanged();
    },
    [list, actions, drafts, onChanged],
  );

  const conversationRef = useRef<string | null>(null);
  conversationRef.current = state.conversationId;

  const startVoice = async () => {
    if (voiceRef.current || busy) return;
    const client = new VoiceClient({
      onStatus: setVoice,
      onMessage: (msg) => {
        if (msg.type === "conversation" && msg.id !== conversationRef.current) {
          ownIdRef.current = msg.id;
          go(msg.id);
        }
        if (msg.type === "state" && msg.state === "thinking") {
          setHearing("writing");
          setVoicePhoto(null);
        }
        if (msg.type === "response_text") voiceTurnRef.current = true;
        if (msg.type === "transcription") setHearing(msg.text ? null : "missed");
        // Un botón de permiso o un error no traen transcripción.
        if (msg.type === "conversation" || msg.type === "error") setHearing(null);
        setState((s) => applyVoiceMessage(s, msg));
        if (msg.type === "state" && (msg.state === "listening" || msg.state === "idle") && voiceTurnRef.current) {
          voiceTurnRef.current = false;
          void syncAfterVoice(conversationRef.current);
        }
      },
      onEnd: (error) => {
        if (voiceRef.current === client) voiceRef.current = null;
        setHearing(null);
        setVoicePhoto(null);
        if (error) toast(error, { tone: "error" });
      },
      onCommand: async (name, args) => {
        if (name === "take_photo") {
          setVoicePhoto("taking");
          try {
            const taken = await snapPhoto();
            setVoicePhoto(taken);
            return { photo: taken.data };
          } catch (e) {
            setVoicePhoto(null);
            throw e;
          }
        }
        if (name === "set_face_greeting") {
          setGreetingByVoice(args.on === true);
          return {};
        }
        throw new Error("Este panel no conoce esa orden. Recarga la página.");
      },
    });
    voiceRef.current = client;
    try {
      await client.start(state.conversationId);
    } catch (e) {
      voiceRef.current = null;
      toast((e as Error).message, { tone: "error" });
    }
  };

  const stopVoice = () => voiceRef.current?.stop();

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const text = input.trim() || (photo ? PHOTO_QUESTION : "");
    if (!text || busy) return;
    setInput("");
    setPhoto(null);
    setShooting(false);
    void send(
      { message: text, ...(state.conversationId ? { conversationId: state.conversationId } : {}), ...(photo ? { photo: photo.data } : {}) },
      photo,
    );
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const decide = (confirmation: "approve" | "reject") => {
    if (voiceRef.current) voiceRef.current.confirm(confirmation);
    else if (state.conversationId) void send({ conversationId: state.conversationId, confirmation });
  };

  const remove = async (c: ConversationSummary) => {
    try {
      await api.chat.remove(c.id);
      if (c.id === state.conversationId) go(null);
      void list.reload();
      toast("Conversación borrada");
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    }
  };

  const open = Boolean(sub);
  const empty = state.messages.length === 0 && !state.draft;

  return (
    <div className={`chat ${open ? "is-open" : ""}`}>
      <aside className="chat-list" aria-label="Conversaciones">
        <button type="button" className="btn primary block" onClick={() => go(null)}>
          <MessageSquarePlus size={16} /> Nueva conversación
        </button>
        <ErrorNote error={list.error} onRetry={() => void list.reload()} />
        <ul>
          {(list.data ?? []).map((c) => (
            <li key={c.id} className={c.id === state.conversationId ? "on" : ""}>
              <a href={`#/asistente/${c.id}`} aria-current={c.id === state.conversationId ? "page" : undefined}>
                <b>
                  {c.channel === "voice" && <Mic size={13} aria-label="Por voz" />}
                  {c.channel === "telegram" && <Send size={13} aria-label="Por Telegram" />}
                  {c.title || "Sin título"}
                </b>
                <small>{new Date(c.updatedAt).toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small>
              </a>
              <button type="button" className="icon-btn" aria-label={`Borrar "${c.title}"`} onClick={() => void remove(c)}>
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
        {list.data?.length === 0 && <p className="fine">Todavía no hay conversaciones.</p>}
      </aside>

      <section className="chat-main" aria-label="Conversación">
        {open && (
          <a className="chat-back link" href="#/asistente">
            ← Conversaciones
          </a>
        )}
        <ErrorNote error={loadError} onRetry={() => sub && void loadConversation(sub)} />

        <div className="chat-log" aria-live="polite" aria-busy={busy}>
          {empty && (
            <div className="chat-hello">
              <h1>¿En qué te ayudo?</h1>
              <p>Puedo revisar tus cupos, leer tu perfil y preparar publicaciones. Nada se publica sin que lo apruebes.</p>
              <div className="chat-suggest">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="btn ghost sm" disabled={busy} onClick={() => void send({ message: s })}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {state.messages.map((m, i) => (
            <Message key={i} message={m} actions={actionsById} drafts={draftsById} toast={toast} onChanged={() => { void actions.reload(); void drafts.reload(); onChanged(); }} />
          ))}
          {state.draft && <Message message={state.draft} actions={actionsById} drafts={draftsById} toast={toast} writing onChanged={() => void actions.reload()} />}

          {state.pending && !busy && voice !== "thinking" && voice !== "speaking" && (
            <div className="chat-confirm" role="group" aria-label="El asistente pide tu permiso">
              <ShieldQuestion size={18} />
              <div>
                <b>{toolLabel(state.pending.tool)}</b>
                <p>El asistente quiere hacer esto y necesita tu permiso. También puedes responder "sí" o "no".</p>
                <ArgsSummary args={state.pending.args} actions={actionsById} />
                <div className="row">
                  <button type="button" className="btn primary sm" onClick={() => decide("approve")}>
                    Aprobar
                  </button>
                  <button type="button" className="btn ghost sm danger" onClick={() => decide("reject")}>
                    Rechazar
                  </button>
                </div>
              </div>
            </div>
          )}

          {state.error && (
            <div className="chat-error" role="alert">
              <CircleAlert size={16} />
              <span>No pude responder: {state.error}</span>
            </div>
          )}
          <div ref={endRef} />
        </div>

        {voice !== "off" && voicePhoto && (
          <div className="cam-attached" role="status">
            {voicePhoto === "taking" ? <Camera size={18} aria-hidden="true" /> : <img src={voicePhoto.url} alt="Foto que ve el asistente" />}
            <span>{voicePhoto === "taking" ? "Cámara encendida: sacando una foto…" : "Le envié esta foto al asistente. No se guarda."}</span>
          </div>
        )}

        {voice !== "off" && (
          <div className={`chat-voice ${voice}`} role="status" aria-live="polite">
            <span className="chat-voice-dot" aria-hidden="true" />
            <span>{voice === "thinking" && hearing === "writing" ? "Pasando a texto lo que dijiste…" : VOICE_LABEL[voice]}</span>
            {voice === "listening" && hearing === "missed" && <span className="fine">No entendí lo último. Repítelo más cerca del micrófono.</span>}
            {voice === "listening" && hearing !== "missed" && <span className="fine">{VOICE_CAMERA_TIP}</span>}
            {(voice === "thinking" || voice === "speaking") && (
              <button type="button" className="btn ghost sm" onClick={() => voiceRef.current?.cancel()}>
                Interrumpir
              </button>
            )}
          </div>
        )}

        {shooting && voice === "off" && (
          <PhotoCapture
            onPhoto={(taken) => {
              setPhoto(taken);
              setShooting(false);
            }}
            onClose={() => setShooting(false)}
          />
        )}
        {photo && !shooting && (
          <div className="cam-attached">
            <img src={photo.url} alt="Foto que vas a enviar" />
            <span>Escribe tu pregunta o envíala así: “{PHOTO_QUESTION}”</span>
            <button type="button" className="icon-btn" aria-label="Quitar la foto" onClick={() => setPhoto(null)}>
              <X size={16} />
            </button>
          </div>
        )}

        <form className="chat-compose" onSubmit={submit}>
          <label htmlFor="chat-input" className="sr">
            Mensaje para el asistente
          </label>
          <textarea
            id="chat-input"
            rows={1}
            value={input}
            maxLength={8000}
            disabled={voice !== "off"}
            placeholder={voice === "off" ? "Escribe un mensaje" : "Modo voz: apaga el micrófono para escribir"}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKey}
          />
          <button
            type="button"
            className={`btn ghost ${shooting ? "on" : ""}`}
            aria-label="Sacar una foto"
            title="Sacar una foto"
            aria-pressed={shooting}
            disabled={busy || voice !== "off"}
            onClick={() => setShooting((s) => !s)}
          >
            <Camera size={18} />
          </button>
          {voice === "off" ? (
            <button type="button" className="btn ghost" aria-label="Hablar con el asistente" title="Hablar" disabled={busy} onClick={() => void startVoice()}>
              <Mic size={18} />
            </button>
          ) : (
            <button type="button" className="btn ghost on" aria-label="Apagar el micrófono" title="Apagar el micrófono" onClick={stopVoice}>
              <MicOff size={18} />
            </button>
          )}
          {busy ? (
            <button type="button" className="btn ghost" aria-label="Detener respuesta" onClick={() => abortRef.current?.abort()}>
              <Square size={16} />
            </button>
          ) : (
            <button className="btn primary" aria-label="Enviar" disabled={(!input.trim() && !photo) || voice !== "off"}>
              <ArrowUp size={18} />
            </button>
          )}
        </form>
      </section>
    </div>
  );
}

function Message({
  message,
  actions,
  drafts,
  toast,
  onChanged,
  writing = false,
}: {
  message: ChatMessageView;
  actions: Map<string, Action>;
  drafts: Map<string, WhatsAppDraft>;
  toast: ToastFn;
  onChanged: () => void;
  writing?: boolean;
}) {
  if (message.role === "user") {
    return (
      <p className="chat-msg me">
        {message.photo && (
          <small className="chat-photo">
            <Camera size={13} aria-hidden="true" /> Foto enviada, no se guardó
          </small>
        )}
        {message.content}
      </p>
    );
  }
  return (
    <div className="chat-msg bot">
      {message.tools?.length ? (
        <ul className="chat-tools">
          {message.tools.map((t) => (
            <ToolChip key={t.id} tool={t} />
          ))}
        </ul>
      ) : null}
      {message.tools
        ?.filter((t) => t.actionId)
        .map((t) => (
          <ActionCard key={t.id} action={actions.get(t.actionId as string)} toast={toast} onChanged={onChanged} />
        ))}
      {message.tools
        ?.filter((t) => t.draftId)
        .map((t) => (
          <WhatsAppCard key={t.id} draft={drafts.get(t.draftId as string)} toast={toast} onChanged={onChanged} />
        ))}
      {message.content && <p>{message.content}</p>}
      {writing && !message.content && (
        <span className="chat-typing" role="status" aria-label="El asistente está escribiendo">
          <i />
          <i />
          <i />
        </span>
      )}
    </div>
  );
}

function ToolChip({ tool }: { tool: ChatToolView }) {
  const icon =
    tool.status === "running" ? (
      <LoaderCircle size={13} className="spin" />
    ) : tool.status === "error" ? (
      <CircleAlert size={13} />
    ) : tool.status === "confirmation" ? (
      <ShieldQuestion size={13} />
    ) : (
      <CircleCheck size={13} />
    );
  const note = { running: "", ok: "", error: " (falló)", confirmation: " (pide permiso)" }[tool.status];
  return (
    <li className={`chat-tool ${tool.status}`}>
      {icon}
      {toolLabel(tool.name)}
      {note}
    </li>
  );
}

const STATUS_LABEL: Partial<Record<Action["status"], [string, "ok" | "warn" | "bad" | "info" | "mute"]>> = {
  pending: ["Espera tu aprobación", "warn"],
  approved: ["Aprobada", "ok"],
  executed: ["Publicada", "ok"],
  rejected: ["Rechazada", "mute"],
  expired: ["Venció", "mute"],
  failed: ["Falló al publicar", "bad"],
  executing: ["Publicando", "info"],
};

const WEB_STATUS_LABEL: typeof STATUS_LABEL = {
  pending: ["Espera tu sí", "warn"],
  executed: ["Enviado", "ok"],
  failed: ["No se envió", "bad"],
  executing: ["Enviando", "info"],
};

/** Borrador creado en el chat: se aprueba o rechaza aquí mismo, contra la cola real. */
export function ActionCard({ action, toast, onChanged }: { action: Action | undefined; toast: ToastFn; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!action) return null;
  const viaWeb = whatsAppWebCall(action);
  // Las demás llamadas a conectores se deciden en Hoy, con todos sus argumentos a la vista.
  if (action.type === "connector_call" && !viaWeb) return null;
  const [label, tone] = action.uncertain ? (["Resultado incierto", "warn"] as const) : (deliveryLabel(action) ?? (viaWeb ? WEB_STATUS_LABEL[action.status] : undefined) ?? STATUS_LABEL[action.status] ?? [action.status, "mute"]);
  const isMessage = action.type === "send_message";
  const approval: [() => Promise<unknown>, string] = isMessage
    ? [() => api.approve(action), "Publicación aprobada"]
    : [() => api.approveAndRun(action), "Publicada"];
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast(done);
      onChanged();
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
      onChanged(); // Puede haber quedado aprobada, fallida o incierta.
    } finally {
      setBusy(false);
    }
  };
  if (viaWeb) {
    const who = viaWeb.contactName ?? viaWeb.to;
    return (
      <div className="chat-action">
        <div className="panel-h">
          <b>{action.status === "pending" ? `¿Lo envío a ${who} por tu WhatsApp Web?` : `WhatsApp Web para ${who}`}</b>
          <Pill tone={tone}>{label}</Pill>
        </div>
        {viaWeb.contactName && <small className="muted num">{viaWeb.to}</small>}
        <p className="post-text">{viaWeb.text}</p>
        {action.error && <p className="fine">{action.error}</p>}
        {action.status === "pending" && (
          <div className="row">
            <button type="button" className="btn primary sm" disabled={busy} onClick={() => void act(() => api.approveAndRun(action), "Enviado por WhatsApp Web")}>
              {busy ? "Enviando…" : "Sí, enviar"}
            </button>
            <button type="button" className="btn ghost sm danger" disabled={busy} onClick={() => void act(() => api.reject(action), "No se envió")}>
              No enviar
            </button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="chat-action">
      <div className="panel-h">
        <b>Borrador de publicación</b>
        <Pill tone={tone}>{label}</Pill>
      </div>
      <p className="post-text">{action.payload.text}</p>
      {action.status === "pending" ? (
        <div className="row">
          <button type="button" className="btn primary sm" disabled={busy} onClick={() => void act(...approval)}>
            {isMessage ? "Aprobar" : "Aprobar y publicar"}
          </button>
          <button type="button" className="btn ghost sm danger" disabled={busy} onClick={() => void act(() => api.reject(action), "Publicación rechazada")}>
            Rechazar
          </button>
          <a className="btn ghost sm" href="#/hoy">
            Editar en Hoy
          </a>
        </div>
      ) : action.status === "approved" ? (
        <p className="fine">
          Ya está aprobada. Puedes publicarla o programarla desde <a className="link" href="#/hoy">Hoy</a>.
        </p>
      ) : null}
    </div>
  );
}

/** Mensaje de WhatsApp listo: el botón abre el chat con el texto y lo envía la persona. */
export function WhatsAppCard({ draft, toast, onChanged }: { draft: WhatsAppDraft | undefined; toast: ToastFn; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!draft) return null;
  const recipient = whatsappRecipient(draft);
  const markSent = async () => {
    setBusy(true);
    try {
      await api.setDraftDone(draft, true);
      onChanged();
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="chat-action">
      <div className="panel-h">
        <b>{recipient ? `WhatsApp para ${recipient}` : "Mensaje de WhatsApp"}</b>
        <Pill tone={draft.doneAt ? "ok" : "warn"}>{draft.doneAt ? "Marcado como enviado" : "Falta que lo envíes"}</Pill>
      </div>
      {draft.contactName && draft.to && <small className="muted num">+{draft.to}</small>}
      <p className="post-text">{draft.draft}</p>
      {!draft.doneAt && (
        <div className="row">
          <a className="btn primary sm" href={whatsappLink(draft)} target="_blank" rel="noreferrer">
            <ExternalLink size={14} /> Abrir en WhatsApp
          </a>
          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void markSent()}>
            Marcar como enviado
          </button>
        </div>
      )}
    </div>
  );
}

function ArgsSummary({ args, actions }: { args: Record<string, unknown>; actions: Map<string, Action> }) {
  const actionId = typeof args.actionId === "string" ? args.actionId : undefined;
  const action = actionId ? actions.get(actionId) : undefined;
  if (action) return <p className="post-text">{action.payload.text}</p>;
  const entries = Object.entries(args);
  if (!entries.length) return null;
  return (
    <dl className="facts">
      {entries.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt>{k}</dt>
          <dd>{typeof v === "string" ? v : JSON.stringify(v)}</dd>
        </div>
      ))}
    </dl>
  );
}
