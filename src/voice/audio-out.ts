// PCM frames from the agent → speaker. Ported from the website's
// hooks/useDemoVoiceSession.ts playFrame (lines 348-364) and flushPlayback
// (lines 366-375): each frame is scheduled at a monotonic cursor so there are
// no gaps between frames; an interruption stops everything queued and resets
// the cursor to "now".
import type { AudioOut } from './types';
import { type AudioEnv, type SharedContext, createSharedContext, defaultAudioEnv } from './audio-env';
import { int16ToFloat32 } from './pcm';

export function createAudioOut(
  env: AudioEnv = defaultAudioEnv(),
  shared: SharedContext = createSharedContext(env, ['out']),
): AudioOut {
  let stopped = false;
  let cursor = 0;
  const active = new Set<AudioBufferSourceNode>();

  function flush(): void {
    active.forEach((src) => {
      src.onended = null;
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
    });
    active.clear();
    const ctx = shared.current();
    cursor = ctx ? ctx.currentTime : 0;
  }

  return {
    play(pcm16, sampleRate) {
      if (stopped) return;
      let c: AudioContext;
      try {
        // Normally already created by audio in, inside the tap.
        c = shared.acquire();
      } catch {
        return;
      }
      const samples = new Int16Array(pcm16, 0, Math.floor(pcm16.byteLength / 2));
      if (samples.length === 0) return;
      const buffer = c.createBuffer(1, samples.length, sampleRate);
      buffer.getChannelData(0).set(int16ToFloat32(samples));
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.connect(c.destination);
      active.add(src);
      src.onended = () => active.delete(src);
      const startAt = Math.max(c.currentTime, cursor);
      src.start(startAt);
      cursor = startAt + buffer.duration;
    },
    flush,
    stop() {
      if (stopped) return;
      flush();
      stopped = true;
      cursor = 0;
      shared.release('out'); // closes the context once capture is done with it too
    },
  };
}
