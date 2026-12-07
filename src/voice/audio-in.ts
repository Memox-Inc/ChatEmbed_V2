// Microphone → 16 kHz 16-bit PCM frames (320 samples, 20 ms).
//
// Capture path, in order: the pcm-downsampler AudioWorklet loaded from a Blob
// URL; if the page blocks that (CSP without blob:, or no AudioWorklet), a
// ScriptProcessorNode running the same resampler on the main thread; if that is
// missing too, start() rejects with an Error named VoiceNotSupportedError.
//
// Ported from the website's hooks/useDemoVoiceSession.ts (start(), lines
// 585-780) and public/audio-worklets/pcm-downsampler.js.
import type { AudioIn } from './types';
import {
  type AudioEnv,
  type SharedContext,
  createSharedContext,
  defaultAudioEnv,
  notSupported,
  resumeWithin,
} from './audio-env';
import { FRAME_SAMPLES, Resampler, createFramer, float32ToInt16 } from './pcm';
import { WORKLET_SOURCE } from './worklet-source';

/** getUserMedia constraints, verbatim from useDemoVoiceSession.ts lines 630-636. */
export const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
    sampleRate: 16000,
  } as MediaTrackConstraints,
};

// Main-thread fallback block size: 64 ms at a 16 kHz context.
const PROCESSOR_BUFFER = 1024;

function ownBuffer(frame: Int16Array): ArrayBuffer {
  const buf = frame.buffer as ArrayBuffer;
  return frame.byteOffset === 0 && frame.byteLength === buf.byteLength
    ? buf
    : buf.slice(frame.byteOffset, frame.byteOffset + frame.byteLength);
}

export function createAudioIn(
  env: AudioEnv = defaultAudioEnv(),
  shared: SharedContext = createSharedContext(env, ['in']),
): AudioIn {
  let started = false;
  let stopped = false;
  let released = false;
  let stream: MediaStream | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let processor: ScriptProcessorNode | null = null;
  const connected: AudioNode[] = [];
  let onTrackEnded: (() => void) | null = null;

  function stop(): void {
    stopped = true;
    if (workletNode) workletNode.port.onmessage = null;
    if (processor) processor.onaudioprocess = null;
    for (const n of connected) {
      try {
        n.disconnect();
      } catch {
        /* noop */
      }
    }
    connected.length = 0;
    workletNode = null;
    processor = null;
    if (stream) {
      // Every track, every exit path: the browser's recording indicator goes off.
      for (const t of stream.getTracks()) {
        if (onTrackEnded) t.removeEventListener('ended', onTrackEnded);
        try {
          t.stop();
        } catch {
          /* noop */
        }
      }
      stream = null;
    }
    onTrackEnded = null;
    if (!released) {
      released = true;
      shared.release('in'); // closes the context once playback is done with it too
    }
  }

  /** Load the worklet from a Blob URL; false when the page or browser refuses. */
  async function loadWorklet(c: AudioContext): Promise<boolean> {
    if (!c.audioWorklet || typeof c.audioWorklet.addModule !== 'function') return false;
    let url: string | null = null;
    try {
      url = env.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
      await c.audioWorklet.addModule(url);
      return true;
    } catch {
      return false; // CSP blocks blob:, no Blob URLs, or the module failed: fall back.
    } finally {
      if (url !== null) env.revokeObjectURL(url);
    }
  }

  const hasProcessor = (c: AudioContext) => typeof c.createScriptProcessor === 'function';

  async function run(
    first: AudioContext,
    resumed: Promise<void>,
    onFrame: (pcm16: ArrayBuffer) => void,
    onLost: () => void,
  ): Promise<void> {
    let c = first;
    await resumed;

    // Load the worklet first; knowing whether any capture path exists before
    // the mic prompt means an unsupported site never asks for the mic.
    let worklet = await loadWorklet(c);
    if (stopped) return;
    if (!worklet && !hasProcessor(c)) {
      throw notSupported('Neither AudioWorklet nor ScriptProcessorNode is available.');
    }

    const s = await env.getUserMedia(MIC_CONSTRAINTS);
    if (stopped) {
      // stop() ran while the permission prompt was open (hook line 649).
      s.getTracks().forEach((t) => t.stop());
      return;
    }
    stream = s;

    // iOS Safari: the permission dialog can suspend a running context.
    // Resume again (no-op when running). Hook lines 655-657.
    await resumeWithin(c);
    if (stopped) return;

    let source: MediaStreamAudioSourceNode;
    try {
      source = c.createMediaStreamSource(s);
    } catch {
      // Firefox refuses to connect a mic stream to a context at another rate.
      // Rebuild the shared context at the default rate and try once more.
      c = shared.rebuildAtDefaultRate();
      await resumeWithin(c);
      if (stopped) return;
      worklet = await loadWorklet(c);
      if (stopped) return;
      try {
        source = c.createMediaStreamSource(s);
      } catch {
        throw notSupported('Could not connect the microphone to Web Audio.');
      }
    }
    connected.push(source);

    let node: AudioNode | null = null;
    if (worklet) {
      try {
        const w = env.createWorkletNode(c, 'pcm-downsampler');
        w.port.onmessage = (ev: MessageEvent) => {
          if (!stopped) onFrame(ownBuffer(ev.data as Int16Array));
        };
        workletNode = w;
        node = w;
      } catch {
        node = null;
      }
    }
    if (!node) {
      if (!hasProcessor(c)) {
        throw notSupported('Neither AudioWorklet nor ScriptProcessorNode is available.');
      }
      const p = c.createScriptProcessor(PROCESSOR_BUFFER, 1, 1);
      const resampler = new Resampler(c.sampleRate);
      const framer = createFramer(FRAME_SAMPLES, (f) => {
        if (!stopped) onFrame(ownBuffer(f));
      });
      p.onaudioprocess = (ev: AudioProcessingEvent) => {
        framer.push(float32ToInt16(resampler.process(ev.inputBuffer.getChannelData(0))));
      };
      processor = p;
      node = p;
    }
    connected.push(node);

    // Keep the graph alive in Chrome with a 0-gain node to the destination
    // (hook lines 775-780). A ScriptProcessor only runs while connected too.
    const silence = c.createGain();
    silence.gain.value = 0;
    silence.connect(c.destination);
    connected.push(silence);
    source.connect(node);
    node.connect(silence);

    let lost = false;
    onTrackEnded = () => {
      if (stopped || lost) return;
      lost = true;
      onLost();
    };
    for (const t of s.getAudioTracks()) t.addEventListener('ended', onTrackEnded);
  }

  return {
    start(onFrame, onLost) {
      if (started) return Promise.reject(new Error('AudioIn already started'));
      started = true;
      // Synchronous part: runs inside the visitor's tap, before any await, so
      // the browser's autoplay rule lets the context run. The shared context
      // is pinned to 16 kHz as the hook does (lines 585-593): the browser's
      // resampler gives speech the server VAD detects; the worklet's resampler
      // is then an identity.
      let c: AudioContext;
      try {
        c = shared.acquire();
      } catch (err) {
        stop();
        return Promise.reject(err);
      }
      const resumed = resumeWithin(c);
      return run(c, resumed, onFrame, onLost).catch((err) => {
        stop();
        throw err;
      });
    },
    stop,
  };
}
