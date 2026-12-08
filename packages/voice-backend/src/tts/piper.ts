import type { VoiceBackendConfig, TTSResult } from '../types.js';
import { spawn, ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

export interface PiperTTSOptions {
  config: VoiceBackendConfig['tts'];
  onError: (error: Error) => void;
}

export class PiperTTS {
  private options: PiperTTSOptions;
  private piperPath: string;
  private modelsDir: string;
  private currentProcess: ChildProcess | null = null;
  private isSpeaking = false;

  constructor(options: PiperTTSOptions) {
    this.options = options;
    this.piperPath = options.config.piperPath ?? this.findPiperBinary();
    this.modelsDir = options.config.modelsDir ?? join(process.cwd(), 'models', 'piper');
  }

  private findPiperBinary(): string {
    // Try common locations
    const candidates = [
      'piper', // In PATH
      '/usr/local/bin/piper',
      '/usr/bin/piper',
      join(process.cwd(), 'bin', 'piper'),
    ];
    
    for (const path of candidates) {
      try {
        // We'll just return the first one and let spawn fail if not found
        return path;
      } catch {
        // Continue
      }
    }
    return 'piper'; // Default to PATH
  }

  async speak(text: string, options?: { rate?: number }): Promise<TTSResult> {
    if (this.isSpeaking) {
      throw new Error('Already speaking');
    }
    
    const { voice } = this.options.config;
    const modelsDir = this.modelsDir;
    const outputPath = join(tmpdir(), `tts-${randomUUID()}.wav`);
    const modelPath = join(modelsDir, `${voice}.onnx`);
    const configPath = join(modelsDir, `${voice}.onnx.json`);
    
    // Verify model exists
    try {
      await fs.access(modelPath);
      await fs.access(configPath);
    } catch {
      throw new Error(`Piper model not found: ${modelPath}. Download from https://github.com/rhasspy/piper/releases`);
    }
    
    this.isSpeaking = true;
    
    return new Promise((resolve, reject) => {
      const args = [
        '--model', modelPath,
        '--config', configPath,
        '--output_file', outputPath,
      ];
      
      if (options?.rate) {
        args.push('--length_scale', String(1 / options.rate));
      }
      
      const proc = spawn(this.piperPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      
      this.currentProcess = proc;
      
      let stderr = '';
      
      proc.stderr?.on('data', (data) => {
        stderr += data.toString();
      });
      
      proc.on('error', (err) => {
        this.isSpeaking = false;
        this.currentProcess = null;
        this.options.onError(err);
        reject(err);
      });
      
      proc.on('close', async (code) => {
        this.isSpeaking = false;
        this.currentProcess = null;
        
        if (code === 0) {
          try {
            const stats = await fs.stat(outputPath);
            resolve({
              audioPath: outputPath,
              duration: stats.size / 32000, // Rough estimate: 16-bit 16kHz mono = 32KB/s
            });
          } catch {
            reject(new Error('Output file not created'));
          }
        } else {
          reject(new Error(`Piper failed with code ${code}: ${stderr}`));
        }
      });
      
      // Send text to piper stdin
      proc.stdin?.write(text);
      proc.stdin?.end();
    });
  }

  stop(): void {
    if (this.currentProcess) {
      this.currentProcess.kill('SIGTERM');
      this.currentProcess = null;
      this.isSpeaking = false;
    }
  }

  isActive(): boolean {
    return this.isSpeaking;
  }

  async getVoices(): Promise<Array<{ id: string; name: string; lang: string }>> {
    try {
      const files = await fs.readdir(this.modelsDir);
      return files
        .filter(f => f.endsWith('.onnx'))
        .map(f => ({
          id: f.replace('.onnx', ''),
          name: f.replace('.onnx', ''),
          lang: f.startsWith('es_') ? 'es-ES' : f.startsWith('en_') ? 'en-US' : 'unknown',
        }));
    } catch {
      return [];
    }
  }

  async cleanup(): Promise<void> {
    this.stop();
  }
}

export function createPiperTTS(options: PiperTTSOptions): PiperTTS {
  return new PiperTTS(options);
}