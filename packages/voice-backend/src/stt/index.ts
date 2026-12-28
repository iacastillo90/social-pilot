import type { Logger } from '@social-pilot/core';

import type { VoiceBackendConfig } from '../types.js';
import { SherpaParakeetSTT } from './sherpa-parakeet.js';
import { WhisperCppSTT } from './whisper-cpp.js';
import { WhisperServerSTT } from './whisper-server.js';

/**
 * Motor de transcripción según `engine` y `runner`. Con el servidor de Whisper o con Parakeet,
 * empieza a cargar el modelo sin hacer esperar a quien llama.
 */
export function createSpeechToText(options: {
  config: VoiceBackendConfig['stt'];
  logger: Logger;
}): WhisperCppSTT | WhisperServerSTT | SherpaParakeetSTT {
  if (options.config.engine === 'parakeet') {
    const parakeet = new SherpaParakeetSTT(options);
    // Si falla, ya quedó en el registro y la primera frase lo vuelve a intentar con el error a la vista.
    parakeet.initialize().catch(() => undefined);
    return parakeet;
  }
  if (options.config.runner === 'cli') return new WhisperCppSTT({ config: options.config });
  const stt = new WhisperServerSTT(options);
  // Si falla, ya quedó en el registro y la primera frase usa el respaldo.
  stt.initialize().catch(() => undefined);
  return stt;
}
