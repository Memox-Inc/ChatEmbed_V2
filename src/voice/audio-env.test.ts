import { describe, expect, it, vi } from 'vitest';
import { NOT_SUPPORTED, resumeWithin } from './audio-env';
import { FakeContext } from './audio-fakes';

describe('resumeWithin', () => {
  it('resolves when resume() leaves the context running', async () => {
    const ctx = new FakeContext();
    await expect(resumeWithin(ctx as unknown as AudioContext)).resolves.toBeUndefined();
  });

  it('rejects with VoiceNotSupportedError when resume() rejects', async () => {
    const ctx = new FakeContext();
    ctx.resume.mockImplementation(async () => {
      throw new Error('blocked');
    });
    await expect(resumeWithin(ctx as unknown as AudioContext)).rejects.toMatchObject({ name: NOT_SUPPORTED });
  });

  it('rejects when resume() resolves but the context is still not running', async () => {
    const ctx = new FakeContext();
    ctx.resume.mockImplementation(async () => undefined);
    await expect(resumeWithin(ctx as unknown as AudioContext)).rejects.toMatchObject({ name: NOT_SUPPORTED });
  });

  it('rejects after the timeout when resume() never settles', async () => {
    vi.useFakeTimers();
    const ctx = new FakeContext();
    ctx.resume.mockImplementation(() => new Promise<void>(() => undefined));
    const p = resumeWithin(ctx as unknown as AudioContext, 100);
    const assertion = expect(p).rejects.toMatchObject({ name: NOT_SUPPORTED });
    await vi.advanceTimersByTimeAsync(150);
    await assertion;
    vi.useRealTimers();
  });
});
