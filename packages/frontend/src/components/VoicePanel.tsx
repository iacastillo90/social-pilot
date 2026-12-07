import { useEffect } from 'react';
import { useVoice } from '@social-pilot/voice';
import { VoiceRecorder } from '@social-pilot/voice/components/VoiceRecorder.js';
import { VoicePlayback } from '@social-pilot/voice/components/VoicePlayback.js';

interface VoicePanelProps {
  onActionExecuted?: () => void;
}

export function VoicePanel({ onActionExecuted }: VoicePanelProps) {
  const { 
    status, 
    ttsState, 
    ttsQueue,
    startListening, 
    stopListening, 
    cancel 
  } = useVoice('es-AR');

  const isListening = status === 'listening';

  // Handle action executed from TTS
  useEffect(() => {
    if (ttsState === 'idle' && ttsQueue.length === 0) {
      onActionExecuted?.();
    }
  }, [ttsState, ttsQueue, onActionExecuted]);

  return (
    <div className="voice-panel" aria-label="Panel de voz">
      <div className="voice-panel-header">
        <h2>Interfaz de Voz</h2>
      </div>
      
      <div className="voice-panel-body">
        <VoiceRecorder
          onTranscript={(result) => {
            // Handle transcript - could trigger command parsing
            if (result.isFinal && result.confidence >= 0.7) {
              // Could parse and execute command
            }
          }}
          disabled={false}
          lang="es-AR"
        />
        
        <VoicePlayback
          queue={ttsQueue}
          voices={[]}
        />
      </div>
      
      <div className="voice-panel-footer">
        <button
          type="button"
          className="voice-btn"
          onClick={isListening ? stopListening : startListening}
          disabled={status === 'processing' || status === 'executing' || status === 'speaking'}
        >
          {isListening ? 'Detener' : 'Escuchar'}
        </button>
        
        <button
          type="button"
          className="voice-btn secondary"
          onClick={cancel}
          disabled={status === 'processing' || status === 'executing'}
        >
          Cancelar
        </button>
      </div>
    </div>
  );
}