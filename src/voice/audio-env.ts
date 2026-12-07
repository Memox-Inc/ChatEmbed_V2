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

/** How long the call waits for a context to start running before giving up. */
export const RESUME_TIMEOUT_MS = 3000;

/**
 * Start resuming now (synchronously, inside the tap) and wait at most
 * `ms`. A context that never starts would otherwise leave the call stuck in
 * 'requesting-mic'; it rejects with VoiceNotSupportedError instead.
 */
export function resumeWithin(ctx: AudioContext, ms: number = RESUME_TIMEOUT_MS): Promise<void> {
  if ((ctx.state as string) === 'running') return Promise.resolve();
  let resumed: Promise<unknown>;
  try {
    resumed = ctx.resume();
  } catch {
    resumed = Promise.resolve(); // judged by the state check below
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(notSupported('The audio context did not start.')), ms);
  });
  return Promise.race([resumed.catch(() => undefined), timeout])
    .then(() => {
      // A rejected resume() or a context that is still not running is a failure, not a pass.
      if ((ctx.state as string) !== 'running') throw notSupported('The audio context did not start.');
    })
    .finally(() => clearTimeout(timer));
}

export type AudioSide = 'in' | 'out';

/**
 * The one AudioContext of a call, shared by capture and playback as in the
 * hook (useDemoVoiceSession.ts lines 593-594: one 16 kHz context for both).
 * Created on first acquire() (inside the tap), closed once, after every side
 * that uses it has released it.
 */
export interface SharedContext {
  /**
   * The context, created on first call: 16 kHz, or the default rate when the
   * browser refuses the 16 kHz option (the resampler copes with any rate).
   * Throws VoiceNotSupportedError when neither works or after it was closed.
   */
  acquire(): AudioContext;
  /** The context if created and not closed, else null. Never creates. */
  current(): AudioContext | null;
  /** Close the current context and create one at the default rate. */
  rebuildAtDefaultRate(): AudioContext;
  /** A side is done with it; the context closes when every side has released. */
  release(side: AudioSide): void;
}

export function createSharedContext(
  env: AudioEnv,
  sides: AudioSide[] = ['in', 'out'],
  /**
   * A context created and resumed inside the tap by the caller. It is adopted
   * instead of making a new one, and is NOT closed on release: its owner
   * closes it. (A rebuild at the default rate closes it and the replacement is
   * ours.)
   */
  provided?: AudioContext,
): SharedContext {
  let ctx: AudioContext | null = null;
  let pending: AudioContext | null = provided ?? null;
  let ownsCtx = !provided;
  let closed = false;
  const holders = new Set<AudioSide>(sides);

  function adopt(c: AudioContext): AudioContext {
    ctx = c;
    keepRunning(c);
    void resumeNow(c); // start resuming inside the tap
    return c;
  }

  function make(withRate: boolean): AudioContext {
    try {
      return withRate ? env.createContext({ sampleRate: 16000 }) : env.createContext();
    } catch (err) {
      if (withRate) return make(false); // some browsers reject the sampleRate option
      throw (err as { name?: string })?.name === NOT_SUPPORTED
        ? err
        : notSupported('Could not create an AudioContext.');
    }
  }

  return {
    acquire() {
      if (closed) throw notSupported('The call audio is closed.');
      if (ctx) return ctx;
      if (pending) {
        const p = pending;
        pending = null;
        return adopt(p);
      }
      return adopt(make(true));
    },
    current: () => ctx,
    rebuildAtDefaultRate() {
      if (closed) throw notSupported('The call audio is closed.');
      if (ctx) closeContext(ctx);
      ctx = null;
      ownsCtx = true;
      return adopt(make(false));
    },
    release(side) {
      holders.delete(side);
      if (holders.size > 0 || closed) return;
      closed = true;
      if (ctx && ownsCtx) closeContext(ctx);
      else if (ctx) ctx.onstatechange = null; // the owner closes it
      ctx = null;
    },
  };
}
