// Source of the capture AudioWorklet, inlined so the widget needs no extra file
// on the customer's site. Copied from the website's
// public/audio-worklets/pcm-downsampler.js (comments trimmed). Loaded from a
// Blob URL by audio-in.ts. Emits Int16 LE PCM, 320 samples (20 ms) per frame,
// at 16 kHz, whatever the context's real sample rate.
export const WORKLET_SOURCE = `
const TARGET_RATE = 16000;
const FRAME_SAMPLES = 320;

class PCMDownsamplerWithResample extends AudioWorkletProcessor {
  constructor() {
    super();
    this._pending = new Int16Array(0);
    this._inputPos = 0.0;
    this._prevSample = 0.0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    const inputLen = channel.length;
    const ratio = sampleRate / TARGET_RATE;
    const outputLen = Math.ceil(inputLen / ratio);
    const resampled = new Float32Array(outputLen);

    let outIdx = 0;
    let pos = this._inputPos;
    let prev = this._prevSample;

    while (outIdx < outputLen) {
      const i0 = Math.floor(pos);
      const i1 = i0 + 1;
      const frac = pos - i0;
      const s0 = i0 < inputLen ? channel[i0] : prev;
      const s1 = i1 < inputLen ? channel[i1] : (i0 < inputLen ? channel[i0] : prev);
      resampled[outIdx] = s0 + frac * (s1 - s0);
      outIdx++;
      pos += ratio;
    }

    this._inputPos = pos - inputLen;
    this._prevSample = channel[inputLen - 1] ?? prev;

    const converted = new Int16Array(resampled.length);
    for (let i = 0; i < resampled.length; i++) {
      const s = resampled[i];
      const c = s < -1 ? -1 : s > 1 ? 1 : s;
      converted[i] = Math.round(c * 0x7fff);
    }

    const merged = new Int16Array(this._pending.length + converted.length);
    merged.set(this._pending, 0);
    merged.set(converted, this._pending.length);

    let off = 0;
    while (off + FRAME_SAMPLES <= merged.length) {
      const frame = merged.slice(off, off + FRAME_SAMPLES);
      this.port.postMessage(frame, [frame.buffer]);
      off += FRAME_SAMPLES;
    }
    this._pending = merged.slice(off);

    return true;
  }
}

registerProcessor("pcm-downsampler", PCMDownsamplerWithResample);
`;
