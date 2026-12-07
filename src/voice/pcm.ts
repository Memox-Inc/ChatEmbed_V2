// Pure PCM helpers for the voice call. No DOM, no Web Audio.
//
// Wire format (website hooks/useDemoVoiceSession.ts): 16-bit little-endian
// mono PCM, base64 in JSON frames. Capture is 16 kHz in 320-sample (20 ms)
// frames, the same as public/audio-worklets/pcm-downsampler.js.

export const TARGET_RATE = 16000;
export const FRAME_SAMPLES = 320; // 20 ms at 16 kHz

/**
 * Stateful linear-interpolation resampler to 16 kHz. A line-by-line port of
 * pcm-downsampler.js process() so the ScriptProcessor fallback produces the
 * same samples as the worklet. Carries the fractional position and the last
 * sample across blocks.
 */
export class Resampler {
  private pos = 0;
  private prev = 0;
  private readonly ratio: number;

  constructor(inputRate: number) {
    this.ratio = inputRate / TARGET_RATE;
  }

  process(channel: Float32Array): Float32Array {
    const inputLen = channel.length;
    if (inputLen === 0) return new Float32Array(0);
    const outputLen = Math.ceil(inputLen / this.ratio);
    const out = new Float32Array(outputLen);
    let pos = this.pos;
    const prev = this.prev;
    for (let i = 0; i < outputLen; i++) {
      const i0 = Math.floor(pos);
      const i1 = i0 + 1;
      const frac = pos - i0;
      const s0 = i0 < inputLen ? channel[i0] : prev;
      const s1 = i1 < inputLen ? channel[i1] : i0 < inputLen ? channel[i0] : prev;
      out[i] = s0 + frac * (s1 - s0);
      pos += this.ratio;
    }
    this.pos = pos - inputLen;
    this.prev = channel[inputLen - 1];
    return out;
  }
}

/** Float32 [-1, 1] → Int16 with clamping and Math.round(x * 0x7fff), as the worklet does. */
export function float32ToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = input[i];
    const c = s < -1 ? -1 : s > 1 ? 1 : s;
    out[i] = Math.round(c * 0x7fff);
  }
  return out;
}

/** Int16 → Float32 by / 0x7fff (hook playFrame, line 354). */
export function int16ToFloat32(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = input[i] / 0x7fff;
  return out;
}

/** One-shot downsample of a block to 16 kHz 16-bit PCM. */
export function downsampleTo16k(input: Float32Array, inputRate: number): Int16Array {
  return float32ToInt16(new Resampler(inputRate).process(input));
}

/** Accumulates samples and emits fixed-size frames, keeping the remainder. */
export function createFramer(
  size: number,
  emit: (frame: Int16Array) => void,
): { push(samples: Int16Array): void } {
  let pending = new Int16Array(0);
  return {
    push(samples) {
      const merged = new Int16Array(pending.length + samples.length);
      merged.set(pending, 0);
      merged.set(samples, pending.length);
      let off = 0;
      while (off + size <= merged.length) {
        emit(merged.slice(off, off + size));
        off += size;
      }
      pending = merged.slice(off);
    },
  };
}

/** Bytes → base64 (hook base64FromInt16, line 243). */
export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/**
 * base64 → an ArrayBuffer holding whole 16-bit samples. A trailing odd byte is
 * dropped (hook int16FromBase64, line 255: Math.floor(byteLength / 2)).
 */
export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const len = binary.length - (binary.length % 2);
  const u8 = new Uint8Array(len);
  for (let i = 0; i < len; i++) u8[i] = binary.charCodeAt(i);
  return u8.buffer;
}
