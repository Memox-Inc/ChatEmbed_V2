import { describe, expect, it } from 'vitest';
import {
  Resampler,
  base64ToArrayBuffer,
  arrayBufferToBase64,
  createFramer,
  downsampleTo16k,
  float32ToInt16,
  int16ToFloat32,
} from './pcm';
import { WORKLET_SOURCE } from './worklet-source';

describe('downsampleTo16k', () => {
  it('48 kHz input of N samples yields N/3 samples', () => {
    const out = downsampleTo16k(new Float32Array(960).fill(0.25), 48000);
    expect(out).toBeInstanceOf(Int16Array);
    expect(out.length).toBe(320);
    expect(out[0]).toBe(Math.round(0.25 * 0x7fff));
  });

  it('is an identity at 16 kHz', () => {
    const input = new Float32Array([0, 0.5, -0.5, 1]);
    expect(Array.from(downsampleTo16k(input, 16000))).toEqual([0, 16384, -16383, 32767]);
  });

  it('interpolates linearly between input samples', () => {
    // ratio 2 (32 kHz): picks every other sample, at whole positions.
    const out = downsampleTo16k(new Float32Array([0, 0.1, 0.2, 0.3]), 32000);
    expect(Array.from(out)).toEqual([0, Math.round(0.2 * 0x7fff)]);
  });

  it('the stateful resampler matches the worklet sample for sample at 44.1 kHz', () => {
    const posted: Int16Array[] = [];
    let Proc: any;
    new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', WORKLET_SOURCE)(
      class {
        port = { postMessage: (f: Int16Array) => posted.push(f) };
      },
      (_n: string, cls: any) => (Proc = cls),
      44100,
    );
    const worklet = new Proc();
    const r = new Resampler(44100);
    const mine: number[] = [];
    for (let b = 0; b < 20; b++) {
      const block = new Float32Array(128).map((_, i) => Math.sin((b * 128 + i) / 7) * 0.8);
      worklet.process([[block]]);
      mine.push(...float32ToInt16(r.process(block)));
    }
    const theirs = posted.flatMap((f) => Array.from(f));
    expect(theirs.length).toBeGreaterThan(0);
    expect(mine.slice(0, theirs.length)).toEqual(theirs);
  });
});

describe('float32ToInt16 / int16ToFloat32', () => {
  it('clamps and scales by 0x7fff like the worklet', () => {
    const out = float32ToInt16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
    expect(Array.from(out)).toEqual([0, 32767, -32767, 32767, -32767, 16384]);
  });

  it('converts back by dividing by 0x7fff like the hook playFrame', () => {
    const out = int16ToFloat32(new Int16Array([0, 32767, -32767]));
    expect(Array.from(out)).toEqual([0, 1, -1]);
  });
});

describe('base64', () => {
  it('encodes little-endian int16 bytes', () => {
    const pcm = new Int16Array([1, -1, 256]);
    expect(arrayBufferToBase64(pcm.buffer)).toBe('AQD//wAB');
  });

  it('decodes back to the same samples', () => {
    const buf = base64ToArrayBuffer('AQD//wAB');
    expect(buf.byteLength).toBe(6);
    expect(Array.from(new Int16Array(buf))).toEqual([1, -1, 256]);
  });

  it('drops a trailing odd byte like the hook int16FromBase64', () => {
    // 3 bytes -> one 16-bit sample.
    expect(base64ToArrayBuffer('AQD/').byteLength).toBe(2);
  });
});

describe('createFramer', () => {
  it('emits 320-sample frames and keeps the remainder', () => {
    const frames: Int16Array[] = [];
    const framer = createFramer(320, (f) => frames.push(f));
    framer.push(new Int16Array(500).fill(1));
    expect(frames.length).toBe(1);
    framer.push(new Int16Array(200).fill(2));
    expect(frames.length).toBe(2);
    expect(frames[0].length).toBe(320);
    expect(frames[1][0]).toBe(1);
    expect(frames[1][319]).toBe(2);
  });
});

describe('WORKLET_SOURCE', () => {
  it('registers pcm-downsampler and emits 320-sample 16 kHz frames', () => {
    const posted: Int16Array[] = [];
    let Proc: any;
    class FakeProcessor {
      port = { postMessage: (f: Int16Array) => posted.push(f) };
    }
    const register = (name: string, cls: any) => {
      expect(name).toBe('pcm-downsampler');
      Proc = cls;
    };
    // eslint-disable-next-line no-new-func
    new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', WORKLET_SOURCE)(
      FakeProcessor,
      register,
      48000,
    );
    const p = new Proc();
    for (let i = 0; i < 8; i++) p.process([[new Float32Array(128).fill(0.5)]]);
    // 8 * 128 = 1024 samples at 48 kHz -> 342 at 16 kHz -> one full frame.
    expect(posted.length).toBe(1);
    expect(posted[0].length).toBe(320);
    expect(posted[0][10]).toBe(16384);
  });
});
