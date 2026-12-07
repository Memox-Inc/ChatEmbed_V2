import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAudioIO } from './audio-io';
import { FakeContext, fakeEnv } from './audio-fakes';

const pcm = (n: number) => new Int16Array(n).fill(1000).buffer;

function contextsWith(env: ReturnType<typeof fakeEnv>, tweak: (c: FakeContext, i: number) => void) {
  env.createContext.mockImplementation((o?: AudioContextOptions) => {
    const c = new FakeContext(o);
    tweak(c, env.contexts.length);
    env.contexts.push(c);
    return c;
  });
}

describe('createAudioIO: one shared context per call', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('capture and playback use one 16 kHz AudioContext, created inside the tap', async () => {
    const env = fakeEnv();
    const { audioIn, audioOut } = createAudioIO(env);
    const p = audioIn.start(() => undefined, () => undefined);
    expect(env.createContext).toHaveBeenCalledTimes(1);
    expect(env.createContext).toHaveBeenCalledWith({ sampleRate: 16000 });
    await p;
    audioOut.play(pcm(160), 24000);
    expect(env.createContext).toHaveBeenCalledTimes(1);
    expect(env.contexts[0].sources.length).toBe(1);
  });

  it('closes the context once, only after both sides stopped (either order)', async () => {
    for (const order of [['in', 'out'], ['out', 'in']] as const) {
      const env = fakeEnv();
      const io = createAudioIO(env);
      await io.audioIn.start(() => undefined, () => undefined);
      io.audioOut.play(pcm(160), 24000);
      const ctx = env.contexts[0];
      const first = order[0] === 'in' ? io.audioIn : io.audioOut;
      const second = order[1] === 'in' ? io.audioIn : io.audioOut;
      first.stop();
      expect(ctx.close).not.toHaveBeenCalled();
      second.stop();
      expect(ctx.close).toHaveBeenCalledTimes(1);
      io.audioIn.stop();
      io.audioOut.stop();
      expect(ctx.close).toHaveBeenCalledTimes(1);
      expect(env.streams[0].tracks[0].stopped).toBe(true);
    }
  });

  it('a failed capture start keeps the context for playback until audio out stops too', async () => {
    const env = fakeEnv();
    env.getUserMedia.mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' }));
    const io = createAudioIO(env);
    await io.audioIn.start(() => undefined, () => undefined).catch(() => undefined);
    expect(env.contexts[0].close).not.toHaveBeenCalled();
    io.audioOut.stop();
    expect(env.contexts[0].close).toHaveBeenCalledTimes(1);
  });

  it('new AudioContext({sampleRate:16000}) throws → retried once without the option', async () => {
    const env = fakeEnv();
    const real = env.createContext.getMockImplementation()!;
    env.createContext.mockImplementation((o?: AudioContextOptions) => {
      if (o?.sampleRate) throw new Error('NotSupportedError: sampleRate');
      return real(o);
    });
    const frames: ArrayBuffer[] = [];
    const io = createAudioIO(env);
    await io.audioIn.start((f) => frames.push(f), () => undefined);
    expect(env.createContext.mock.calls).toEqual([[{ sampleRate: 16000 }], []]);
    env.workletNodes[0].port.onmessage!({ data: new Int16Array(320) });
    expect(frames.length).toBe(1);
  });

  it('both context constructions throw → VoiceNotSupportedError, no mic prompt', async () => {
    const env = fakeEnv();
    env.createContext.mockImplementation(() => {
      throw new Error('nope');
    });
    const io = createAudioIO(env);
    const err = await io.audioIn.start(() => undefined, () => undefined).catch((e) => e);
    expect(err.name).toBe('VoiceNotSupportedError');
    expect(env.createContext).toHaveBeenCalledTimes(2);
    expect(env.getUserMedia).not.toHaveBeenCalled();
  });

  it('createMediaStreamSource throws (rate mismatch) → context rebuilt at the default rate, capture and playback work', async () => {
    const env = fakeEnv();
    contextsWith(env, (c, i) => {
      if (i === 0) {
        c.createMediaStreamSource.mockImplementation(() => {
          throw new Error('NotSupportedError: sample rate mismatch');
        });
      }
    });
    const frames: ArrayBuffer[] = [];
    const io = createAudioIO(env);
    await io.audioIn.start((f) => frames.push(f), () => undefined);
    expect(env.createContext.mock.calls).toEqual([[{ sampleRate: 16000 }], []]);
    expect(env.contexts[0].close).toHaveBeenCalledTimes(1);
    const ctx = env.contexts[1];
    expect(ctx.audioWorklet!.addModule).toHaveBeenCalled(); // worklet reloaded on the new context
    env.workletNodes[0].port.onmessage!({ data: new Int16Array(320) });
    expect(frames.length).toBe(1);
    io.audioOut.play(pcm(160), 24000);
    expect(ctx.sources.length).toBe(1);
    io.audioIn.stop();
    io.audioOut.stop();
    expect(ctx.close).toHaveBeenCalledTimes(1);
  });

  it('createMediaStreamSource throws on the rebuilt context too → VoiceNotSupportedError, tracks stopped', async () => {
    const env = fakeEnv();
    contextsWith(env, (c) => {
      c.createMediaStreamSource.mockImplementation(() => {
        throw new Error('nope');
      });
    });
    const io = createAudioIO(env);
    const err = await io.audioIn.start(() => undefined, () => undefined).catch((e) => e);
    expect(err.name).toBe('VoiceNotSupportedError');
    expect(env.streams[0].tracks.every((t) => t.stopped)).toBe(true);
  });

  it('createObjectURL throws → ScriptProcessor fallback, frames still arrive', async () => {
    const env = fakeEnv();
    env.createObjectURL.mockImplementation(() => {
      throw new Error('no blob URLs');
    });
    const frames: ArrayBuffer[] = [];
    const io = createAudioIO(env);
    await io.audioIn.start((f) => frames.push(f), () => undefined);
    expect(env.revokeObjectURL).not.toHaveBeenCalled();
    expect(env.createWorkletNode).not.toHaveBeenCalled();
    env.contexts[0].processor.onaudioprocess!({
      inputBuffer: { getChannelData: () => new Float32Array(320).fill(0.5) },
    });
    expect(frames.length).toBe(1);
  });

  it('a context that never resumes rejects with VoiceNotSupportedError after 3 s', async () => {
    vi.useFakeTimers();
    const env = fakeEnv();
    contextsWith(env, (c) => {
      c.resume.mockImplementation(() => new Promise(() => undefined));
    });
    const io = createAudioIO(env);
    let err: any = null;
    const p = io.audioIn.start(() => undefined, () => undefined).catch((e) => (err = e));
    await vi.advanceTimersByTimeAsync(2999);
    expect(err).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(err.name).toBe('VoiceNotSupportedError');
    expect(env.getUserMedia).not.toHaveBeenCalled();
  });
});

describe('createAudioIO: a context provided by the tap', () => {
  it('adopts exactly that context, creates no other, resumes it and does not close it on release', async () => {
    const env = fakeEnv();
    const ctx = new FakeContext({ sampleRate: 16000 });
    const io = createAudioIO(env, ctx as unknown as AudioContext);
    const p = io.audioIn.start(() => undefined, () => undefined);
    expect(ctx.resume).toHaveBeenCalled();
    await p;
    io.audioOut.play(pcm(160), 24000);
    expect(env.createContext).not.toHaveBeenCalled();
    expect(ctx.sources.length).toBe(1);
    io.audioIn.stop();
    io.audioOut.stop();
    expect(ctx.close).not.toHaveBeenCalled(); // the owner (the chat bundle) closes it
  });
});

