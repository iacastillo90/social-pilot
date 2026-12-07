import { useState, useCallback, useEffect, useRef } from 'react';
import { 
  getSTTService, 
  TTSQueue, 
  commandParser, 
  executeVoiceCommand,
  type STTResult,
  type VoiceCommand,
  type SupportedLanguage,
} from '../index.js';

export type VoiceStatus = 
  | 'idle' 
  | 'listening' 
  | 'parsing' 
  | 'executing' 
  | 'speaking' 
  | 'error'
  | 'processing';

export interface UseVoiceState {
  status: VoiceStatus;
  transcript: string;
  isFinal: boolean;
  confidence: number;
  currentIntent: VoiceCommand['intent'] | null;
  isProcessing: boolean;
  error: string | null;
  ttsState: 'idle' | 'speaking' | 'paused';
  ttsQueue: string[];
  currentTtsIndex: number;
}

export interface UseVoiceActions {
  startListening: () => Promise<void>;
  stopListening: () => Promise<void>;
  cancel: () => void;
  clearError: () => void;
  addToTtsQueue: (text: string) => Promise<void>;
  clearTtsQueue: () => void;
}

export interface UseVoiceReturn extends UseVoiceState, UseVoiceActions {}

const CONFIDENCE_THRESHOLD = 0.7;
const CLARIFICATION_PROMPTS: Record<SupportedLanguage, string> = {
  'es-AR': 'No entendí bien tu comando. ¿Podrías repetirlo o ser más específico?',
  'en-US': 'I didn\'t understand your command clearly. Could you repeat or be more specific?',
};

export function useVoice(lang: SupportedLanguage = 'es-AR'): UseVoiceReturn {
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [transcript, setTranscript] = useState('');
  const [isFinal, setIsFinal] = useState(false);
  const [confidence, setConfidence] = useState(0);
  const [currentIntent, setCurrentIntent] = useState<VoiceCommand['intent'] | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ttsState, setTtsState] = useState<'idle' | 'speaking' | 'paused'>('idle');
  const [ttsQueue, setTtsQueue] = useState<string[]>([]);
  const [currentTtsIndex, setCurrentTtsIndex] = useState(0);

  const sttServiceRef = useRef<ReturnType<typeof getSTTService> | null>(null);
  const isListeningRef = useRef(false);
  const processingRef = useRef(false);

  // Lazy initialize STT service
  const getSttService = useCallback(() => {
    if (!sttServiceRef.current) {
      sttServiceRef.current = getSTTService();
    }
    return sttServiceRef.current;
  }, []);

  // Subscribe to TTS state changes
  useEffect(() => {
    TTSQueue.onStateChange(setTtsState);
    return () => {
      TTSQueue.onStateChange(() => {});
    };
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const resetToIdle = useCallback(() => {
    setStatus('idle');
    setTranscript('');
    setIsFinal(false);
    setConfidence(0);
    setCurrentIntent(null);
    setIsProcessing(false);
    isListeningRef.current = false;
    processingRef.current = false;
  }, []);

  const handleSttResult = useCallback(async (result: STTResult) => {
    setTranscript(result.transcript);
    setIsFinal(result.isFinal);
    setConfidence(result.confidence);

    if (result.isFinal && !processingRef.current) {
      processingRef.current = true;
      await processFinalTranscript(result.transcript, result.confidence);
      processingRef.current = false;
    }
  }, []);

  const processFinalTranscript = async (finalTranscript: string, _finalConfidence: number) => {
    setStatus('parsing');
    setIsProcessing(true);

    try {
      const parsedCommand = await commandParser.parse(finalTranscript);
      setCurrentIntent(parsedCommand.intent);

      if (parsedCommand.confidence < CONFIDENCE_THRESHOLD) {
        // Low confidence - ask for clarification
        setStatus('speaking');
        const clarificationText = CLARIFICATION_PROMPTS[lang];
        await TTSQueue.speak({ text: clarificationText, lang });
        resetToIdle();
        return;
      }

      // High confidence - execute command
      setStatus('executing');
      const response = await executeVoiceCommand(parsedCommand);
      
      // Add response to TTS queue
      setStatus('speaking');
      await TTSQueue.speak({ text: response, lang });
      
      // Wait for TTS to complete
      // We'll use a simple timeout as a proxy - in reality we'd track queue completion
      await new Promise(resolve => setTimeout(resolve, 1000));
      
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Error desconocido';
      setError(errorMessage);
      setStatus('error');
      
      // Speak error message
      await TTSQueue.speak({ 
        text: `Error: ${errorMessage}`, 
        lang 
      });
    } finally {
      setIsProcessing(false);
      resetToIdle();
    }
  };

  const handleSttError = useCallback((err: { code: string; message: string }) => {
    setError(err.message);
    setStatus('error');
    isListeningRef.current = false;
  }, []);

  // Set up STT callbacks
  useEffect(() => {
    const service = getSttService();
    service.onResult(handleSttResult);
    service.onError(handleSttError);

    return () => {
      service.onResult(() => {});
      service.onError(() => {});
    };
  }, [getSttService, handleSttResult, handleSttError]);

  const startListening = useCallback(async () => {
    if (isListeningRef.current || status === 'processing' || status === 'executing' || status === 'speaking') {
      return;
    }

    clearError();
    setStatus('listening');
    isListeningRef.current = true;

    try {
      const service = getSttService();
      await service.start({ lang });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Error al iniciar reconocimiento';
      setError(errorMessage);
      setStatus('error');
      isListeningRef.current = false;
    }
  }, [status, lang, clearError, getSttService]);

  const stopListening = useCallback(async () => {
    if (!isListeningRef.current) return;

    isListeningRef.current = false;
    setStatus('processing');
    
    try {
      const service = getSttService();
      await service.stop();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Error al detener reconocimiento';
      setError(errorMessage);
      setStatus('error');
    }
  }, [getSttService]);

  const cancel = useCallback(() => {
    if (isListeningRef.current) {
      const service = getSttService();
      service.stop();
      isListeningRef.current = false;
    }
    TTSQueue.stop();
    resetToIdle();
  }, [getSttService, resetToIdle]);

  const addToTtsQueue = useCallback(async (text: string) => {
    setTtsQueue(prev => [...prev, text]);
    await TTSQueue.speak({ text, lang });
  }, [lang]);

  const clearTtsQueue = useCallback(() => {
    TTSQueue.stop();
    setTtsQueue([]);
    setCurrentTtsIndex(0);
  }, []);

  return {
    // State
    status,
    transcript,
    isFinal,
    confidence,
    currentIntent,
    isProcessing,
    error,
    ttsState,
    ttsQueue,
    currentTtsIndex,
    // Actions
    startListening,
    stopListening,
    cancel,
    clearError,
    addToTtsQueue,
    clearTtsQueue,
  };
}