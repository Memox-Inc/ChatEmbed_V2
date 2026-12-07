import type { VoiceInit } from './types';

/** Whether the chat header should offer the call button. Pure and tiny: lives in the chat bundle. */
export function shouldShowCallButton(a: {
  voice: VoiceInit | null;
  option: 'auto' | 'off' | undefined;
  isSecureContext: boolean;
  hasGetUserMedia: boolean;
  hasAudioContext: boolean;
}): boolean {
  return (
    !!a.voice &&
    a.voice.widget === true &&
    a.option !== 'off' &&
    a.isSecureContext &&
    a.hasGetUserMedia &&
    a.hasAudioContext
  );
}
