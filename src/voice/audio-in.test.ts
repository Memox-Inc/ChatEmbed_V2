import { describe, expect, it, vi } from 'vitest';
import { createAudioIn } from './audio-in';
import { fakeEnv } from './audio-fakes';

const flush = () => new Promise((r) => setTimeout(r, 0));

function feedProcessor(env: ReturnType<typeof fakeEnv>, samples: Float32Array): void {
  const p = env.contexts[0].processor;
  p.onaudioprocess!({ inputBuffer: { getChannelData: () => samples } });
}

describe('createAudioIn', () => {
  it('creates the 16 kHz context and starts resuming it synchronously, inside the tap', () => {
    const env = fakeEnv();
    const audioIn = createAudioIn(env);
    void audioIn.start(() => undefined, () => undefined);
    expect(env.createContext).toHaveBeenCalledWith({ sampleRate: 16000 });
    expect(env.contexts[0].resume).toHaveBeenCalled();
  });

  it('asks for the microphone with the hook constraints', async () => {
    const env = fakeEnv();
    await createAudioIn(env).start(() => undefined, () => undefined);
    expect(env.getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
        sampleRate: 16000,
      },
    });
  });

  it('loads the worklet from a Blob URL, revokes it, and forwards worklet frames', async () => {
    const env = fakeEnv();
    const frames: ArrayBuffer[] = [];
    await createAudioIn(env).start((f) => frames.push(f), () => undefined);
    const ctx = env.contexts[0];
    expect(ctx.audioWorklet!.addModule).toHaveBeenCalledWith('blob:worklet-1');
    expect(env.revokeObjectURL).toHaveBeenCalledWith('blob:worklet-1');
    expect(env.createWorkletNode).toHaveBeenCalledWith(ctx, 'pcm-downsampler');
    env.workletNodes[0].port.onmessage!({ data: new Int16Array(320).fill(7) });
    expect(frames.length).toBe(1);
    expect(frames[0].byteLength).toBe(640);
    expect(new Int16Array(frames[0])[0]).toBe(7);
  });

  it('Review Focus 2: addModule rejects -> ScriptProcessor fallback still delivers frames', async () => {
    const env = fakeEnv();
    // The page CSP blocks blob: worklets, so addModule rejects.
    const { FakeContext } = await import('./audio-fakes');
    env.createContext.mockImplementation((o?: AudioContextOptions) => {
      const c = new FakeContext(o);
      c.sampleRate = 48000;
      c.audioWorklet!.addModule.mockRejectedValue(new Error('CSP'));
      env.contexts.push(c);
      return c;
    });
    const frames: ArrayBuffer[] = [];
    await createAudioIn(env).start((f) => frames.push(f), () => undefined);
    expect(env.revokeObjectURL).toHaveBeenCalledWith('blob:worklet-1');
    expect(env.createWorkletNode).not.toHaveBeenCalled();
    expect(env.contexts[0].createScriptProcessor).toHaveBeenCalled();
    feedProcessor(env, new Float32Array(960).fill(0.5));
    expect(frames.length).toBe(1);
    const pcm = new Int16Array(frames[0]);
    expect(pcm.length).toBe(320);
    expect(pcm[5]).toBe(16384);
  });

  it('worklet node construction throws -> ScriptProcessor fallback', async () => {
    const env = fakeEnv({ sampleRate: 16000 });
    env.createWorkletNode.mockImplementation(() => {
      throw new Error('no node');
    });
    const frames: ArrayBuffer[] = [];
    await createAudioIn(env).start((f) => frames.push(f), () => undefined);
    feedProcessor(env, new Float32Array(320).fill(0.5));
    expect(frames.length).toBe(1);
  });

  it('both paths fail -> rejects with VoiceNotSupportedError and leaves no track live', async () => {
    const env = fakeEnv();
    const { FakeContext } = await import('./audio-fakes');
    env.createContext.mockImplementation((o?: AudioContextOptions) => {
      const c = new FakeContext(o);
      c.audioWorklet = undefined;
      c.createScriptProcessor = undefined;
      env.contexts.push(c);
      return c;
    });
    const err = await createAudioIn(env)
      .start(() => undefined, () => undefined)
      .catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('VoiceNotSupportedError');
    expect(env.contexts[0].close).toHaveBeenCalled();
    env.streams.forEach((s) => s.tracks.forEach((t) => expect(t.stopped).toBe(true)));
  });

  it('no AudioContext at all -> VoiceNotSupportedError', async () => {
    const env = fakeEnv();
    env.createContext.mockImplementation(() => {
      throw Object.assign(new Error('x'), { name: 'VoiceNotSupportedError' });
    });
    const err = await createAudioIn(env).start(() => undefined, () => undefined).catch((e) => e);
    expect(err.name).toBe('VoiceNotSupportedError');
    expect(env.getUserMedia).not.toHaveBeenCalled();
  });

  it('a getUserMedia rejection passes through unchanged and closes the context', async () => {
    const env = fakeEnv();
    const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    env.getUserMedia.mockRejectedValue(denied);
    const err = await createAudioIn(env).start(() => undefined, () => undefined).catch((e) => e);
    expect(err).toBe(denied);
    expect(env.contexts[0].close).toHaveBeenCalled();
  });

  it('stop() stops every track of the stream and closes the context', async () => {
    const env = fakeEnv({ tracks: 2 });
    const audioIn = createAudioIn(env);
    await audioIn.start(() => undefined, () => undefined);
    const ctx = env.contexts[0];
    audioIn.stop();
    expect(env.streams[0].tracks.every((t) => t.stopped)).toBe(true);
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(ctx.onstatechange).toBeNull();
    expect(env.workletNodes[0].port.onmessage).toBeNull();
    audioIn.stop(); // idempotent
    expect(ctx.close).toHaveBeenCalledTimes(1);
  });

  it('stop() while the microphone prompt is open stops the stream once it arrives', async () => {
    const env = fakeEnv();
    let resolveMic!: (s: unknown) => void;
    const { FakeStream } = await import('./audio-fakes');
    const stream = new FakeStream();
    env.getUserMedia.mockImplementation(() => new Promise((r) => (resolveMic = r)));
    const audioIn = createAudioIn(env);
    const frames: ArrayBuffer[] = [];
    const p = audioIn.start((f) => frames.push(f), () => undefined);
    await flush();
    audioIn.stop();
    resolveMic(stream);
    await p.catch(() => undefined);
    expect(stream.tracks[0].stopped).toBe(true);
    expect(env.workletNodes.length).toBe(0);
  });

  it('a track that ends reports onLost once; not after stop()', async () => {
    const env = fakeEnv();
    const onLost = vi.fn();
    const audioIn = createAudioIn(env);
    await audioIn.start(() => undefined, onLost);
    env.streams[0].tracks[0].fireEnded();
    env.streams[0].tracks[0].fireEnded();
    expect(onLost).toHaveBeenCalledTimes(1);

    const env2 = fakeEnv();
    const onLost2 = vi.fn();
    const in2 = createAudioIn(env2);
    await in2.start(() => undefined, onLost2);
    in2.stop();
    env2.streams[0].tracks[0].fireEnded();
    expect(onLost2).not.toHaveBeenCalled();
  });

  it('iOS "interrupted" state is resumed automatically for the life of the call', async () => {
    const env = fakeEnv();
    await createAudioIn(env).start(() => undefined, () => undefined);
    const ctx = env.contexts[0];
    ctx.resume.mockClear();
    ctx.state = 'interrupted';
    ctx.onstatechange!();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    ctx.state = 'closed';
    ctx.onstatechange!();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
  });

  it('keeps the graph alive with a 0-gain node to the destination', async () => {
    const env = fakeEnv();
    await createAudioIn(env).start(() => undefined, () => undefined);
    const ctx = env.contexts[0];
    const gain = ctx.createGain.mock.results[0].value;
    expect(gain.gain.value).toBe(0);
    expect(gain.connect).toHaveBeenCalledWith(ctx.destination);
    expect(env.workletNodes[0].connect).toHaveBeenCalledWith(gain);
  });
});
