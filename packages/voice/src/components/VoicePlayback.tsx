import { useState, useEffect, useCallback } from 'react';
import { TTSQueue, type VoiceOption } from '../index.js';

interface VoicePlaybackProps {
  queue: string[];
  voices: VoiceOption[];
  selectedVoiceId?: string;
  onVoiceChange?: (voiceId: string) => void;
  onQueueChange?: (queue: string[]) => void;
}

export function VoicePlayback({ 
  queue, 
  voices, 
  selectedVoiceId, 
  onVoiceChange,
  onQueueChange 
}: VoicePlaybackProps) {
  const [ttsState, setTtsState] = useState<'idle' | 'speaking' | 'paused'>('idle');
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // Subscribe to TTS state changes
  useEffect(() => {
    TTSQueue.onStateChange(setTtsState);
    return () => {
      TTSQueue.onStateChange(() => {});
    };
  }, []);

  // Handle queue changes
  useEffect(() => {
    if (queue.length === 0) {
      setCurrentIndex(0);
      setIsPlaying(false);
    } else if (ttsState === 'idle' && isPlaying && currentIndex < queue.length - 1) {
      setCurrentIndex(prev => prev + 1);
    } else if (ttsState === 'speaking' && !isPlaying) {
      setIsPlaying(true);
    }
  }, [queue, ttsState, isPlaying, currentIndex]);

  const handlePlayPause = useCallback(async () => {
    if (ttsState === 'speaking') {
      TTSQueue.stop();
      setIsPlaying(false);
    } else if (ttsState === 'paused') {
      // Web Speech API doesn't have resume on queue level, 
      // but we can re-speak the current item
      if (currentIndex < queue.length) {
        await TTSQueue.speak({ 
          text: queue[currentIndex], 
          voiceId: selectedVoiceId ?? undefined
        } as import('../index.js').TTSOptions);
        setIsPlaying(true);
      }
    } else if (queue.length > 0) {
      // Start from current index
      for (let i = currentIndex; i < queue.length; i++) {
        await TTSQueue.speak({ 
          text: queue[i], 
          voiceId: selectedVoiceId ?? undefined
        } as import('../index.js').TTSOptions);
      }
      setIsPlaying(true);
    }
  }, [ttsState, queue, currentIndex, selectedVoiceId]);

  const handleStop = useCallback(() => {
    TTSQueue.stop();
    setCurrentIndex(0);
    setIsPlaying(false);
  }, []);

  const handleSkip = useCallback(() => {
    if (currentIndex < queue.length - 1) {
      TTSQueue.stop();
      setCurrentIndex(prev => prev + 1);
      // The effect will pick up the next item
    } else {
      handleStop();
    }
  }, [currentIndex, queue.length, handleStop]);

  const handleVoiceChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
    onVoiceChange?.(e.target.value);
  }, [onVoiceChange]);

  const handleClearQueue = useCallback(() => {
    TTSQueue.stop();
    onQueueChange?.([]);
  }, [onQueueChange]);

  if (queue.length === 0 && ttsState === 'idle') {
    return (
      <div className="voice-playback empty">
        <p className="empty-message">No hay mensajes en la cola de reproducción</p>
        <div className="voice-selector">
          <label htmlFor="voice-select">Voz:</label>
          <select
            id="voice-select"
            value={selectedVoiceId || ''}
            onChange={handleVoiceChange}
            disabled={voices.length === 0}
          >
            <option value="">Voz predeterminada</option>
            {voices.map(voice => (
              <option key={voice.id} value={voice.id}>
                {voice.name} ({voice.lang})
              </option>
            ))}
          </select>
        </div>
      </div>
    );
  }

  return (
    <div className="voice-playback">
      <div className="playback-header">
        <h3>Reproducción de voz</h3>
        <div className="voice-selector">
          <label htmlFor="voice-select">Voz:</label>
          <select
            id="voice-select"
            value={selectedVoiceId || ''}
            onChange={handleVoiceChange}
            disabled={voices.length === 0}
          >
            <option value="">Voz predeterminada</option>
            {voices.map(voice => (
              <option key={voice.id} value={voice.id}>
                {voice.name} ({voice.lang})
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="playback-queue">
        {queue.map((text, index) => (
          <div
            key={index}
            className={`queue-item ${index === currentIndex ? 'current' : ''} ${index < currentIndex ? 'played' : ''}`}
            aria-current={index === currentIndex ? 'true' : 'false'}
          >
            <span className="item-index">{index + 1}</span>
            <span className="item-text">{text}</span>
            {index === currentIndex && ttsState === 'speaking' && (
              <span className="speaking-indicator" aria-live="polite">► Reproduciendo</span>
            )}
          </div>
        ))}
      </div>

      <div className="playback-controls">
        <button
          type="button"
          className="control-btn"
          onClick={handlePlayPause}
          disabled={queue.length === 0}
          aria-label={ttsState === 'speaking' ? 'Pausar reproducción' : 'Reproducir cola'}
        >
          {ttsState === 'speaking' ? (
            <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20" aria-hidden="true">
              <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20" aria-hidden="true">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>
        
        <button
          type="button"
          className="control-btn"
          onClick={handleSkip}
          disabled={queue.length === 0 || currentIndex >= queue.length - 1}
          aria-label="Saltar al siguiente"
        >
          <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20" aria-hidden="true">
            <path d="M4 18l8.5-6L4 6v12zM15.5 18l8.5-6L15.5 6v12z" />
          </svg>
        </button>
        
        <button
          type="button"
          className="control-btn stop-btn"
          onClick={handleStop}
          disabled={ttsState === 'idle' && currentIndex === 0}
          aria-label="Detener reproducción"
        >
          <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20" aria-hidden="true">
            <path d="M6 6h12v12H6z" />
          </svg>
        </button>

        {queue.length > 0 && (
          <button
            type="button"
            className="control-btn clear-btn"
            onClick={handleClearQueue}
            aria-label="Limpiar cola"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="20" height="20" aria-hidden="true">
              <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            </svg>
          </button>
        )}
      </div>

      <div className="playback-status" aria-live="polite">
        {ttsState === 'speaking' && currentIndex < queue.length && (
          <span>Reproduciendo {currentIndex + 1} de {queue.length}</span>
        )}
        {ttsState === 'paused' && (
          <span>Pausado en {currentIndex + 1} de {queue.length}</span>
        )}
        {ttsState === 'idle' && queue.length > 0 && currentIndex >= queue.length && (
          <span>Reproducción completada</span>
        )}
      </div>
    </div>
  );
}