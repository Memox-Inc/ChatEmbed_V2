import { describe, expect, it } from 'vitest';
import { shouldShowCallButton } from './gate';
import type { VoiceInit } from './types';

const voice: VoiceInit = { wsUrl: 'wss://x/ws', maxCallSeconds: 300, widget: true, recorded: false };
const ok = { voice, option: 'auto' as const, isSecureContext: true, hasGetUserMedia: true, hasAudioContext: true };

describe('shouldShowCallButton', () => {
  it('is true when everything allows it', () => {
    expect(shouldShowCallButton(ok)).toBe(true);
  });
  it('treats an undefined option as auto', () => {
    expect(shouldShowCallButton({ ...ok, option: undefined })).toBe(true);
  });
  it.each([
    ['no voice block', { voice: null }],
    ['widget flag off', { voice: { ...voice, widget: false } }],
    ['option off', { option: 'off' as const }],
    ['insecure context', { isSecureContext: false }],
    ['no getUserMedia', { hasGetUserMedia: false }],
    ['no AudioContext', { hasAudioContext: false }],
  ])('is false with %s', (_n, patch) => {
    expect(shouldShowCallButton({ ...ok, ...patch })).toBe(false);
  });
});
