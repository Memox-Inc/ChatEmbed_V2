// One voice call: the state machine over the call WebSocket. No DOM here;
// audio and the socket come in through `deps` so tests use fakes.
//
// Wire protocol ported verbatim from the website's
// hooks/useDemoVoiceSession.ts (lines noted inline):
//   out: {type:"audio", pcm:<base64 16-bit LE, 16 kHz>}   (line 772)
//        {type:"end"} right before the client closes      (lines 416-421)
//   in:  {type:"audio", pcm, sample_rate?=24000}          (line 717-729)
//        {type:"clear"} → flush queued playback           (line 730)
//        {type:"transcript", speaker:"user"|"agent"|..., text} (line 732)
//        {type:"call_ended", reason?}                     (line 742)
//        {type:"error", message?}                         (line 749)
import type { AudioIn, AudioOut, CallEndReason, CallState, VoiceInit } from './types';
import { bookingRelay } from '../connection/booking';
import { describeMicError, mapCloseCode } from './reasons';
import { arrayBufferToBase64, base64ToArrayBuffer } from './pcm';
import { isMicBlockedInAppBrowser } from './in-app-browser';
import { createAudioIO } from './audio-io';
import { NOT_SUPPORTED } from './audio-env';

export interface SessionDeps {
  createSocket(url: string): WebSocket;
  audioIn: AudioIn;
  audioOut: AudioOut;
  now(): number;
  /** Android Meta in-app browsers never grant the mic. Defaults to a UA check. */
  micBlockedInAppBrowser?(): boolean;
}

export interface CallSession {
  start(): Promise<void>;
  setMuted(m: boolean): void;
  end(): void;
  readonly state: CallState;
}

export type TranscriptSpeaker = 'agent' | 'visitor' | 'system';

export interface CreateCallSessionOptions {
  booking?: boolean;
  init: VoiceInit;
  deps: SessionDeps;
  /** `code` is the raw WebSocket close code, set only when the server closed the socket. */
  onState(s: CallState, reason?: CallEndReason, code?: number): void;
  /**
   * One transcript chunk as the server sent it. The server streams partial
   * chunks; joining a speaker's run (the hook merges same-speaker chunks less
   * than 5 s apart, lines 318-346) is the UI's job.
   */
  onTranscript(line: { speaker: TranscriptSpeaker; text: string }): void;
  onTick(secondsLeft: number): void;
}

const WS_OPEN = 1; // WebSocket.OPEN, without relying on the global.
const DEFAULT_PLAYBACK_RATE = 24000; // hook line 729

/**
 * Real browser deps. Audio in/out are single-use: call this fresh for every call.
 * `audioContext` is the context the chat bundle created and resumed inside the tap.
 */
export function defaultSessionDeps(audioContext?: AudioContext): SessionDeps {
  const { audioIn, audioOut } = createAudioIO(undefined, audioContext);
  return {
    createSocket: (url) => new WebSocket(url),
    audioIn,
    audioOut,
    now: () => Date.now(),
    micBlockedInAppBrowser: () => isMicBlockedInAppBrowser(),
  };
}

function speakerOf(raw: unknown): TranscriptSpeaker {
  if (raw === 'user') return 'visitor';
  if (raw === 'agent') return 'agent';
  return 'system';
}

export function createCallSession(o: CreateCallSessionOptions): CallSession {
  const { init, deps } = o;
  let state: CallState = 'idle';
  let startPromise: Promise<void> | null = null;
  let socket: WebSocket | null = null;
  const booking = bookingRelay((status) => {
    if (socket?.readyState === WS_OPEN) safe(() => socket?.send(JSON.stringify(status)));
  });
  let muted = false;
  let tickTimer: ReturnType<typeof setInterval> | null = null;

  const terminal = () => state === 'ended' || state === 'error';

  function setState(s: CallState, reason?: CallEndReason, code?: number): void {
    state = s;
    try {
      o.onState(s, reason, code);
    } catch {
      /* a UI bug must not break teardown */
    }
  }

  function safe(fn: () => void): void {
    try {
      fn();
    } catch {
      /* noop */
    }
  }

  /** Tear everything down once. Audio in is stopped on every call regardless. */
  function finish(s: 'ended' | 'error', reason: CallEndReason, code?: number): void {
    safe(() => deps.audioIn.stop());
    if (terminal()) return;
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = null;
    booking.reset();
    const ws = socket;
    socket = null;
    if (ws) {
      // Null the handlers BEFORE closing so our own close does not report
      // again (hook lines 408-415), then send the end signal if open.
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      safe(() => {
        if (ws.readyState === WS_OPEN) ws.send(JSON.stringify({ type: 'end' }));
      });
      safe(() => ws.close());
    }
    safe(() => deps.audioOut.stop());
    setState(s, reason, code);
  }

  function tick(startedAt: number): void {
    const elapsed = Math.floor((deps.now() - startedAt) / 1000);
    safe(() => o.onTick(Math.max(0, init.maxCallSeconds - elapsed)));
  }

  function onMessage(ev: MessageEvent): void {
    let data: any;
    try {
      data = JSON.parse(ev.data as string);
    } catch {
      return; // non-JSON frames ignored (hook line 752)
    }
    if (!data || typeof data !== 'object') return;
    switch (data.type) {
      case 'show_booking':
        if (o.booking) booking.show(data);
        break;
      case 'audio':
        if (typeof data.pcm === 'string') {
          // A malformed frame (bad base64, bad rate) is dropped; the call goes on.
          safe(() =>
            deps.audioOut.play(base64ToArrayBuffer(data.pcm), data.sample_rate ?? DEFAULT_PLAYBACK_RATE),
          );
        }
        break;
      case 'clear':
        // Barge-in: the visitor spoke over the agent; drop queued audio.
        deps.audioOut.flush();
        break;
      case 'transcript':
        safe(() => o.onTranscript({ speaker: speakerOf(data.speaker), text: data.text ?? '' }));
        break;
      case 'call_ended':
        // The agent ended the call (end_call tool, MMX-896). time_limit is the
        // server's cap (hook line 748).
        finish('ended', data.reason === 'time_limit' ? 'time-limit' : 'agent');
        break;
      case 'error':
        finish('error', 'unavailable');
        break;
      default:
        break;
    }
  }

  function connect(): void {
    setState('connecting');
    let ws: WebSocket;
    try {
      ws = deps.createSocket(init.wsUrl);
    } catch {
      finish('error', 'unavailable');
      return;
    }
    socket = ws;
    let opened = false;

    ws.onopen = () => {
      if (socket !== ws) return;
      opened = true;
      setState('live');
      const startedAt = deps.now();
      tick(startedAt);
      tickTimer = setInterval(() => tick(startedAt), 1000);
    };
    ws.onerror = () => {
      if (socket !== ws) return;
      finish('error', opened ? 'dropped' : 'unavailable');
    };
    // Only fires for closes we did not start (finish() nulls it first).
    ws.onclose = (ev: CloseEvent) => {
      if (socket !== ws) return;
      const reason = mapCloseCode(ev.code);
      // 4002 = the call reached its time limit: a normal end (hook line 700).
      finish(reason === 'time-limit' ? 'ended' : 'error', reason, ev.code);
    };
    ws.onmessage = onMessage;
  }

  function onFrame(pcm16: ArrayBuffer): void {
    const ws = socket;
    if (!ws || ws.readyState !== WS_OPEN) return; // hook line 757
    // Muted: keep the stream going with silence of the same length, as the
    // hook does by disabling the track (lines 436-444: a disabled track
    // delivers zeros), so the server's audio clock never stalls.
    const out = muted ? new ArrayBuffer(pcm16.byteLength) : pcm16;
    safe(() => ws.send(JSON.stringify({ type: 'audio', pcm: arrayBufferToBase64(out) })));
  }

  function onLost(): void {
    if (terminal()) return;
    finish('error', 'mic-lost');
  }

  async function run(): Promise<void> {
    // (0) Android Meta in-app browsers never grant the mic (MMX-949): fail
    // fast instead of a doomed prompt (hook lines 477-486).
    const blocked = deps.micBlockedInAppBrowser ?? (() => isMicBlockedInAppBrowser());
    if (blocked()) {
      finish('error', 'in-app-browser');
      return;
    }

    setState('requesting-mic');
    // Everything up to audioIn.start's first internal await runs synchronously
    // inside this task. The AudioContext itself was created and resumed in the
    // visitor's tap by the chat bundle and handed in (see defaultSessionDeps);
    // here it is adopted, not created.
    let mic: Promise<void>;
    try {
      mic = deps.audioIn.start(onFrame, onLost);
    } catch (err) {
      mic = Promise.reject(err);
    }
    try {
      await mic;
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      finish('error', name === NOT_SUPPORTED ? 'not-supported' : describeMicError(err));
      return;
    }
    if (terminal()) {
      // end() ran while the mic prompt was open: make sure the mic is off.
      safe(() => deps.audioIn.stop());
      return;
    }
    connect();
  }

  return {
    start() {
      if (startPromise) return startPromise;
      if (terminal()) return Promise.resolve();
      startPromise = run();
      return startPromise;
    },
    setMuted(m) {
      muted = m;
    },
    end() {
      finish('ended', 'visitor');
    },
    get state() {
      return state;
    },
  };
}
