import { useEffect, useRef, useState } from "react";

import { attachCamera, cameraError, closeCamera, openCamera, takePhoto, type Photo } from "./camera";

/** Vista de la cámara para sacar una foto. Se abre con un clic y se apaga al sacarla o al cancelar. */
export function PhotoCapture({ onPhoto, onClose }: { onPhoto: (photo: Photo) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    void (async () => {
      try {
        const opened = await openCamera({ width: 1280, height: 720 });
        if (stopped || !videoRef.current) return closeCamera(opened);
        stream = opened;
        await attachCamera(videoRef.current, opened);
        if (!stopped) setReady(true);
      } catch (e) {
        if (!stopped) setError(cameraError(e));
      }
    })();
    return () => {
      stopped = true;
      closeCamera(stream);
    };
  }, []);

  const shoot = () => {
    if (!videoRef.current) return;
    try {
      onPhoto(takePhoto(videoRef.current));
    } catch (e) {
      setError(cameraError(e));
    }
  };

  return (
    <div className="cam-shot" role="group" aria-label="Sacar una foto">
      <video ref={videoRef} muted playsInline aria-label="Lo que ve la cámara" />
      {error && (
        <p className="form-err" role="alert">
          {error}
        </p>
      )}
      <p className="fine">La foto se envía al modelo de IA que configuraste junto con tu pregunta. Social Pilot no la guarda.</p>
      <div className="row">
        <button type="button" className="btn primary sm" disabled={!ready} onClick={shoot}>
          Sacar foto
        </button>
        <button type="button" className="btn ghost sm" onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
