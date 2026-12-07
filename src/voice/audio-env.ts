// The browser audio surface the voice call needs, injectable so tests can fake
// it (jsdom has no Web Audio). Defaults to the real globals.

export interface AudioEnv {
  /** new AudioContext(options). Throws VoiceNotSupportedError when there is none. */
  createContext(options?: AudioContextOptions): AudioContext;
  /** new AudioWorkletNode(ctx, name). */
  createWorkletNode(ctx: AudioContext, name: string): AudioWorkletNode;
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

export const NOT_SUPPORTED = 'VoiceNotSupportedError';

/** The error both capture paths failing (or no Web Audio at all) rejects with. */
export function notSupported(message: string): Error {
  const err = new Error(message);
  err.name = NOT_SUPPORTED;
  return err;
}

export function defaultAudioEnv(): AudioEnv {
  return {
    createContext(options) {
      const Ctor: typeof AudioContext | undefined =
        (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
      if (!Ctor) throw notSupported('No AudioContext in this browser.');
      return new Ctor(options);
    },
    createWorkletNode(ctx, name) {
      return new AudioWorkletNode(ctx, name);
    },
    getUserMedia(constraints) {
      const md = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
      if (!md?.getUserMedia) return Promise.reject(notSupported('No getUserMedia in this browser.'));
      return md.getUserMedia(constraints);
    },
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
  };
}

/**
 * Keep a context running for the life of the call. Starting mic capture on iOS
 * can put the context into the WebKit-only "interrupted" state, which would
 * leave the call live with dead air. WebKit uses sticky activation for Web
 * Audio, so resume() outside the original tap is honoured.
 * Copied from useDemoVoiceSession.ts lines 596-606.
 */
export function keepRunning(ctx: AudioContext): void {
  ctx.onstatechange = () => {
    const s = ctx.state as string;
    if (s !== 'running' && s !== 'closed') void ctx.resume().catch(() => undefined);
  };
}

/** Start resuming now (inside the tap); never throws. */
export function resumeNow(ctx: AudioContext): Promise<void> {
  if ((ctx.state as string) === 'running') return Promise.resolve();
  try {
    return ctx.resume().catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

/** Detach the auto-resume listener BEFORE closing (hook lines 402-405). */
export function closeContext(ctx: AudioContext): void {
  ctx.onstatechange = null;
  try {
    void ctx.close().catch(() => undefined);
  } catch {
    /* already closed */
  }
}
