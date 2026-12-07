import { useState, useEffect, useRef, useCallback } from 'react';
import { getSTTService, type STTResult, type SupportedLanguage } from '../index.js';

export type RecorderState = 'idle' | 'listening' | 'processing' | 'error';

interface VoiceRecorderProps {
  onTranscript: (result: STTResult) => void;
  disabled?: boolean;
  lang?: SupportedLanguage;
}

export function VoiceRecorder({ onTranscript, disabled = false, lang = 'es-AR' }: VoiceRecorderProps) {
  const [state, setState] = useState<RecorderState>('idle');
  const [audioLevel, setAudioLevel] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number | null>(null);
  const sttServiceRef = useRef<ReturnType<typeof getSTTService> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  // Initialize STT service
  useEffect(() => {
    sttServiceRef.current = getSTTService();
    
    sttServiceRef.current.onResult((result: STTResult) => {
      onTranscript(result);
      if (result.isFinal) {
        setState('processing');
      }
    });

    sttServiceRef.current.onError((error) => {
      setState('error');
      setErrorMessage(error.message);
      
      // Reset to idle after showing error
      setTimeout(() => {
        setState('idle');
        setErrorMessage(null);
      }, 3000);
    });

    return () => {
      sttServiceRef.current?.stop();
    };
  }, [onTranscript]);

  // Audio level visualization
  const startVisualization = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      
      audioContextRef.current = new AudioContext();
      const source = audioContextRef.current.createMediaStreamSource(stream);
      analyserRef.current = audioContextRef.current.createAnalyser();
      analyserRef.current.fftSize = 256;
      source.connect(analyserRef.current);
      
      const draw = () => {
        if (!analyserRef.current || !canvasRef.current) return;
        
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        
        const bufferLength = analyserRef.current.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);
        analyserRef.current.getByteFrequencyData(dataArray);
        
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        
        const barWidth = canvas.width / bufferLength;
        let x = 0;
        
        let maxLevel = 0;
        for (let i = 0; i < bufferLength; i++) {
          const value = dataArray[i] ?? 0;
          const barHeight = (value / 255) * canvas.height;
          maxLevel = Math.max(maxLevel, value);
          
          const hue = 200 + (value / 255) * 60;
          ctx.fillStyle = `hsl(${hue}, 70%, 50%)`;
          ctx.fillRect(x, canvas.height - barHeight, barWidth, barHeight);
          x += barWidth + 1;
        }
        
        setAudioLevel(maxLevel / 255);
        animationRef.current = requestAnimationFrame(draw);
      };
      
      draw();
    } catch (err) {
      console.warn('Could not start audio visualization:', err);
    }
  }, []);

  const stopVisualization = useCallback(() => {
    if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop());
      mediaStreamRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const handleStart = useCallback(async () => {
    if (disabled || state !== 'idle') return;
    
    setErrorMessage(null);
    setState('listening');
    
    await startVisualization();
    
    try {
      await sttServiceRef.current?.start({ lang });
    } catch (err) {
      setState('error');
      setErrorMessage(err instanceof Error ? err.message : 'Error al iniciar reconocimiento');
      stopVisualization();
    }
  }, [disabled, state, lang, startVisualization, stopVisualization]);

  const handleStop = useCallback(async () => {
    if (state !== 'listening') return;
    
    setState('processing');
    await sttServiceRef.current?.stop();
    stopVisualization();
  }, [state, stopVisualization]);

  const handleClick = useCallback(() => {
    if (state === 'idle' || state === 'error') {
      handleStart();
    } else if (state === 'listening') {
      handleStop();
    }
  }, [state, handleStart, handleStop]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopVisualization();
      sttServiceRef.current?.stop();
    };
  }, [stopVisualization]);

  const getAriaLabel = () => {
    switch (state) {
      case 'idle': return 'Iniciar grabación de voz';
      case 'listening': return 'Detener grabación, estoy escuchando';
      case 'processing': return 'Procesando comando de voz';
      case 'error': return `Error: ${errorMessage || 'Error desconocido'}`;
    }
  };

  const getStatusText = () => {
    switch (state) {
      case 'idle': return 'Listo para escuchar';
      case 'listening': return 'Escuchando...';
      case 'processing': return 'Procesando...';
      case 'error': return errorMessage || 'Error';
    }
  };

  return (
    <div className="voice-recorder" role="region" aria-label="Grabadora de voz">
      <div className="recorder-button-container">
        <button
          type="button"
          className={`recorder-button ${state}`}
          onClick={handleClick}
          disabled={disabled || state === 'processing'}
          aria-label={getAriaLabel()}
          aria-pressed={state === 'listening'}
          aria-live={state === 'listening' ? 'polite' : 'off'}
        >
          <span className="button-icon" aria-hidden="true">
            {state === 'listening' ? (
              <svg viewBox="0 0 24 24" fill="currentColor" width="24" height="24">
                <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
                <path fill="none" d="M0 0h24v24H0z" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="currentColor" width="24" height="24">
                <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.91-5.36c-.49-.31-1.08-.31-1.57 0l-2.12 1.34c-.49.31-.78.92-.78 1.57v5.1c0 1.66 1.34 3 3 3s3-1.34 3-3v-5.1c0-.65-.29-1.26-.78-1.57l-2.12-1.34zM17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
              </svg>
            )}
          </span>
          <span className="button-text" aria-hidden="true">
            {state === 'idle' ? 'Hablar' : state === 'listening' ? 'Escuchando' : 'Procesando'}
          </span>
        </button>
      </div>
      
      <div className="recorder-visualizer" aria-hidden="true">
        <canvas
          ref={canvasRef}
          width={200}
          height={60}
          className="waveform-canvas"
        />
        <div className="audio-level-indicator" style={{ width: `${audioLevel * 100}%` }} />
      </div>
      
      <div 
        className="recorder-status" 
        aria-live="polite"
        aria-atomic="true"
      >
        {getStatusText()}
      </div>
      
      {errorMessage && (
        <div className="recorder-error" role="alert">
          {errorMessage}
        </div>
      )}
    </div>
  );
}