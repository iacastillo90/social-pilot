import type { Logger } from '@social-pilot/core';

import type { VoiceBackendConfig } from '../types.js';
import { WhisperCppSTT } from './whisper-cpp.js';
import { WhisperServerSTT } from './whisper-server.js';

/** Motor de transcripción según `runner`. Con el servidor, empieza a cargar el modelo sin hacer esperar a quien llama. */
export function createSpeechToText(options: {
  config: VoiceBackendConfig['stt'];
  logger: Logger;
}): WhisperCppSTT | WhisperServerSTT {
  if (options.config.runner === 'cli') return new WhisperCppSTT({ config: options.config });
  const stt = new WhisperServerSTT(options);
  // Si falla, ya quedó en el registro y la primera frase usa el respaldo.
  stt.initialize().catch(() => undefined);
  return stt;
}
