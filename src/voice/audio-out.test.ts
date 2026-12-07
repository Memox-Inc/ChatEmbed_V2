import { describe, expect, it } from 'vitest';
import { createAudioOut } from './audio-out';
import { fakeEnv } from './audio-fakes';

const pcm = (n: number, v = 0x7fff) => new Int16Array(n).fill(v).buffer;

describe('createAudioOut', () => {
  it('standalone, it creates and resumes one 16 kHz context on first play', () => {
    const env = fakeEnv();
    const out = createAudioOut(env);
    out.play(pcm(160), 16000);
    out.play(pcm(160), 16000);
    expect(env.createContext).toHaveBeenCalledTimes(1);
    expect(env.createContext).toHaveBeenCalledWith({ sampleRate: 16000 });
    expect(env.contexts[0].resume).toHaveBeenCalled();
  });

  it('converts int16 to float by /0x7fff at the frame sample rate', () => {
    const env = fakeEnv();
    const out = createAudioOut(env);
    out.play(new Int16Array([0x7fff, -0x7fff, 0]).buffer, 24000);
    const b = env.contexts[0].buffers[0];
    expect(b.rate).toBe(24000);
    expect(Array.from(b.data)).toEqual([1, -1, 0]);
    expect(env.contexts[0].sources[0].connect).toHaveBeenCalledWith(env.contexts[0].destination);
  });

  it('schedules frames back to back on a monotonic cursor', () => {
    const env = fakeEnv();
    const out = createAudioOut(env);
    out.play(pcm(0), 16000); // creates the context
    const ctx = env.contexts[0];
    ctx.currentTime = 1;
    out.play(pcm(1600), 16000); // 0.1 s
    out.play(pcm(1600), 16000);
    expect(ctx.sources[0].start).toHaveBeenCalledWith(1);
    expect(ctx.sources[1].start.mock.calls[0][0]).toBeCloseTo(1.1);
    // The cursor never schedules in the past.
    ctx.currentTime = 5;
    out.play(pcm(1600), 16000);
    expect(ctx.sources[2].start).toHaveBeenCalledWith(5);
  });

  it('flush() stops queued audio and resets the cursor to now (barge-in)', () => {
    const env = fakeEnv();
    const out = createAudioOut(env);
    out.play(pcm(0), 16000); // creates the context
    const ctx = env.contexts[0];
    out.play(pcm(16000), 16000); // 1 s
    out.play(pcm(16000), 16000);
    ctx.currentTime = 0.2;
    out.flush();
    expect(ctx.sources[0].stop).toHaveBeenCalled();
    expect(ctx.sources[1].stop).toHaveBeenCalled();
    out.play(pcm(160), 16000);
    expect(ctx.sources[2].start).toHaveBeenCalledWith(0.2);
  });

  it('finished sources are forgotten and not stopped again by flush', () => {
    const env = fakeEnv();
    const out = createAudioOut(env);
    out.play(pcm(160), 16000);
    const src = env.contexts[0].sources[0];
    src.onended!();
    out.flush();
    expect(src.stop).not.toHaveBeenCalled();
  });

  it('stop() closes the context and ignores later frames', () => {
    const env = fakeEnv();
    const out = createAudioOut(env);
    out.play(pcm(160), 16000);
    const ctx = env.contexts[0];
    out.stop();
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(ctx.onstatechange).toBeNull();
    out.play(pcm(160), 16000);
    expect(env.createContext).toHaveBeenCalledTimes(1);
    out.stop();
    expect(ctx.close).toHaveBeenCalledTimes(1);
  });

  it('auto-resumes an "interrupted" context', () => {
    const env = fakeEnv();
    const out = createAudioOut(env);
    out.play(pcm(0), 16000); // creates the context
    const ctx = env.contexts[0];
    ctx.resume.mockClear();
    ctx.state = 'interrupted';
    ctx.onstatechange!();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
  });
});
