import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { VoiceRecorder } from '../src/components/VoiceRecorder.js';
import { VoicePlayback } from '../src/components/VoicePlayback.js';

// Helper: check if element exists in DOM
const exists = (el: Element | null) => el !== null;

// Helper: check if element has specific text
const hasText = (el: Element | null, text: string) => 
  el?.textContent?.includes(text);

// Test voice recorder component - renders without requiring STT mocks
describe('VoiceRecorder Component - Rendering', () => {
  it('renders button', () => {
    const { container } = render(<VoiceRecorder onTranscript={() => {}} />);
    const button = container.querySelector('button');
    expect(exists(button)).toBe(true);
  });

  it('renders region role', () => {
    const { container } = render(<VoiceRecorder onTranscript={() => {}} />);
    const region = container.querySelector('[role="region"]');
    expect(exists(region)).toBe(true);
  });

  it('renders status text', () => {
    const { container } = render(<VoiceRecorder onTranscript={() => {}} />);
    const status = container.querySelector('.recorder-status');
    expect(exists(status)).toBe(true);
    expect(hasText(status, 'Listo')).toBe(true);
  });

  it('renders waveform canvas', () => {
    const { container } = render(<VoiceRecorder onTranscript={() => {}} />);
    const canvas = container.querySelector('canvas');
    expect(exists(canvas)).toBe(true);
  });

  it('renders without errors', () => {
    const { container } = render(<VoiceRecorder onTranscript={() => {}} disabled={true} />);
    expect(exists(container.querySelector('.voice-recorder'))).toBe(true);
  });
});

// Test voice playback component - renders without requiring TTS mocks
describe('VoicePlayback Component - Rendering', () => {
  it('renders empty state', () => {
    const { container } = render(<VoicePlayback queue={[]} voices={[]} />);
    expect(exists(container.querySelector('.voice-playback'))).toBe(true);
  });

  it('renders voice selector', () => {
    const voices = [{ id: 'v1', name: 'Test Voice', lang: 'en-US' }];
    const { container } = render(<VoicePlayback queue={[]} voices={voices} />);
    const select = container.querySelector('select');
    expect(exists(select)).toBe(true);
  });

  it('renders queue items', () => {
    const { container } = render(<VoicePlayback queue={['msg1', 'msg2']} voices={[]} />);
    const items = container.querySelectorAll('.queue-item');
    expect(items.length).toBe(2);
  });

  it('renders playback controls', () => {
    const { container } = render(<VoicePlayback queue={['msg']} voices={[]} />);
    const controls = container.querySelectorAll('.control-btn');
    expect(controls.length).toBeGreaterThan(0);
  });
});