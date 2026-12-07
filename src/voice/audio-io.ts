// Capture and playback for one call over ONE AudioContext, as the hook does
// (useDemoVoiceSession.ts lines 593-594). The context is created on
// audioIn.start() (inside the visitor's tap) and closed once, after both
// sides are stopped. Single use: create a fresh pair for every call.
import type { AudioIn, AudioOut } from './types';
import { type AudioEnv, createSharedContext, defaultAudioEnv } from './audio-env';
import { createAudioIn } from './audio-in';
import { createAudioOut } from './audio-out';

export function createAudioIO(
  env: AudioEnv = defaultAudioEnv(),
  audioContext?: AudioContext,
): { audioIn: AudioIn; audioOut: AudioOut } {
  const shared = createSharedContext(env, ['in', 'out'], audioContext);
  return { audioIn: createAudioIn(env, shared), audioOut: createAudioOut(env, shared) };
}
