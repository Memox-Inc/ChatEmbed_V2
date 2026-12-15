import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCallSession, type SessionDeps } from './session';
import { base64ToArrayBuffer } from './pcm';
import type { CallEndReason, CallState, VoiceInit } from './types';

class FakeSocket {
  readyState = 0;
  sent: any[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  constructor(public url: string) {}
  send = vi.fn((s: string) => {
    this.sent.push(JSON.parse(s));
  });
  close = vi.fn(() => {
    this.readyState = 3;
  });
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: '' });
  }
  error(): void {
    this.onerror?.({});
  }
  message(obj: unknown): void {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

const INIT: VoiceInit = { wsUrl: 'wss://hub.test/ws/voice/web-call/?session_token=t', maxCallSeconds: 180, widget: true, recorded: false };

function setup(opts: { booking?: boolean; micError?: unknown; blockedInApp?: boolean; holdMic?: boolean } = {}) {
  const sockets: FakeSocket[] = [];
  let onFrame: ((pcm: ArrayBuffer) => void) | null = null;
  let onLost: (() => void) | null = null;
  let releaseMic: (() => void) | null = null;
  let nowMs = 1_000_000;
  const audioIn = {
    start: vi.fn((f: (pcm: ArrayBuffer) => void, l: () => void) => {
      onFrame = f;
      onLost = l;
      if (opts.micError) return Promise.reject(opts.micError);
      if (opts.holdMic) return new Promise<void>((r) => (releaseMic = r));
      return Promise.resolve();
    }),
    stop: vi.fn(),
  };
  const audioOut = { play: vi.fn(), flush: vi.fn(), stop: vi.fn() };
  const deps: SessionDeps = {
    createSocket: vi.fn((url: string) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s as unknown as WebSocket;
    }),
    audioIn,
    audioOut,
    now: () => nowMs,
    micBlockedInAppBrowser: () => !!opts.blockedInApp,
  };
  const states: Array<[CallState, CallEndReason | undefined]> = [];
  const codes: Array<number | undefined> = [];
  const lines: Array<{ speaker: string; text: string }> = [];
  const ticks: number[] = [];
  const session = createCallSession({
    booking: opts.booking,
    init: INIT,
    deps,
    onState: (s, r, c) => {
      states.push([s, r]);
      codes.push(c);
    },
    onTranscript: (l) => lines.push(l),
    onTick: (n) => ticks.push(n),
  });
  return {
    session,
    deps,
    audioIn,
    audioOut,
    sockets,
    states,
    codes,
    lines,
    ticks,
    frame: (pcm: ArrayBuffer) => onFrame!(pcm),
    lose: () => onLost!(),
    releaseMic: () => releaseMic!(),
    advance: (ms: number) => {
      nowMs += ms;
      vi.advanceTimersByTime(ms);
    },
  };
}

function last<T>(a: T[]): T {
  return a[a.length - 1];
}

async function live(t: ReturnType<typeof setup>) {
  await t.session.start();
  t.sockets[0].open();
}

describe('createCallSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('happy path: requesting-mic → connecting → live, audio and transcript flow, end() tears down', async () => {
    const t = setup();
    await live(t);
    expect(t.states).toEqual([
      ['requesting-mic', undefined],
      ['connecting', undefined],
      ['live', undefined],
    ]);
    expect(t.session.state).toBe('live');
    expect(t.sockets[0].url).toBe(INIT.wsUrl);

    // Server audio: base64 16-bit PCM + sample_rate reaches audioOut.play.
    t.sockets[0].message({ type: 'audio', pcm: 'AQD//wAB', sample_rate: 24000 });
    expect(t.audioOut.play).toHaveBeenCalledTimes(1);
    const [buf, rate] = t.audioOut.play.mock.calls[0];
    expect(Array.from(new Int16Array(buf))).toEqual([1, -1, 256]);
    expect(rate).toBe(24000);

    t.sockets[0].message({ type: 'transcript', speaker: 'user', text: 'hi' });
    t.sockets[0].message({ type: 'transcript', speaker: 'agent', text: 'hello' });
    expect(t.lines).toEqual([
      { speaker: 'visitor', text: 'hi' },
      { speaker: 'agent', text: 'hello' },
    ]);

    const socket = t.sockets[0];
    t.session.end();
    expect(last(socket.sent)).toEqual({ type: 'end' });
    expect(socket.close).toHaveBeenCalled();
    expect(t.audioIn.stop).toHaveBeenCalled();
    expect(t.audioOut.stop).toHaveBeenCalled();
    expect(last(t.states)).toEqual(['ended', 'visitor']);
    expect(t.session.state).toBe('ended');
  });

  it('defaults a missing sample_rate to 24000 like the hook', async () => {
    const t = setup();
    await live(t);
    t.sockets[0].message({ type: 'audio', pcm: 'AQD//wAB' });
    expect(t.audioOut.play.mock.calls[0][1]).toBe(24000);
  });

  it('starts audio in synchronously, before any await (user gesture)', () => {
    const t = setup();
    void t.session.start();
    expect(t.audioIn.start).toHaveBeenCalledTimes(1);
  });

  it('Review Focus 3: start() twice → one socket and one audioIn.start', async () => {
    const t = setup();
    await Promise.all([t.session.start(), t.session.start()]);
    await t.session.start();
    expect(t.audioIn.start).toHaveBeenCalledTimes(1);
    expect(t.deps.createSocket).toHaveBeenCalledTimes(1);
  });

  it('Review Focus 4: end() twice never throws and always stops audio in', async () => {
    const t = setup();
    await live(t);
    expect(() => t.session.end()).not.toThrow();
    expect(() => t.session.end()).not.toThrow();
    expect(t.audioIn.stop).toHaveBeenCalledTimes(2);
    expect(t.states.filter(([s]) => s === 'ended').length).toBe(1);
  });

  it('Review Focus 4: end() after an error never throws and stops audio in', async () => {
    const t = setup();
    await t.session.start();
    t.sockets[0].serverClose(4429);
    t.audioIn.stop.mockClear();
    expect(() => t.session.end()).not.toThrow();
    expect(t.audioIn.stop).toHaveBeenCalledTimes(1);
    expect(last(t.states)).toEqual(['error', 'busy']);
  });

  it('end() on a socket whose close() throws still stops audio in', async () => {
    const t = setup();
    await live(t);
    t.sockets[0].close.mockImplementation(() => {
      throw new Error('boom');
    });
    t.sockets[0].send.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => t.session.end()).not.toThrow();
    expect(t.audioIn.stop).toHaveBeenCalled();
    expect(t.audioOut.stop).toHaveBeenCalled();
  });

  it('Review Focus 5: the mic track ends while live → error/mic-lost, socket closed', async () => {
    const t = setup();
    await live(t);
    t.lose();
    expect(last(t.states)).toEqual(['error', 'mic-lost']);
    expect(t.sockets[0].close).toHaveBeenCalled();
    expect(t.audioIn.stop).toHaveBeenCalled();
    expect(t.audioOut.stop).toHaveBeenCalled();
  });

  it('socket closes 4429 before open → error/busy', async () => {
    const t = setup();
    await t.session.start();
    t.sockets[0].serverClose(4429);
    expect(last(t.states)).toEqual(['error', 'busy']);
    expect(t.audioIn.stop).toHaveBeenCalled();
  });

  it('socket closes 4404 → error/unavailable (the fresh-init retry is the caller’s)', async () => {
    const t = setup();
    await t.session.start();
    t.sockets[0].serverClose(4404);
    expect(last(t.states)).toEqual(['error', 'unavailable']);
  });

  it('reports the raw close code for server closes, and no code otherwise', async () => {
    for (const code of [4404, 4402, 4403, 4429, 4500]) {
      const t = setup();
      await t.session.start();
      t.sockets[0].serverClose(code);
      expect(last(t.codes)).toBe(code);
    }
    const t = setup();
    await live(t);
    t.session.end();
    expect(last(t.codes)).toBeUndefined();
    const e = setup();
    await e.session.start();
    e.sockets[0].onerror?.({} as Event);
    expect(last(e.states)).toEqual(['error', 'unavailable']);
    expect(last(e.codes)).toBeUndefined();
  });

  it('socket closes 4002 while live → ended/time-limit', async () => {
    const t = setup();
    await live(t);
    t.sockets[0].serverClose(4002);
    expect(last(t.states)).toEqual(['ended', 'time-limit']);
    expect(t.audioIn.stop).toHaveBeenCalled();
  });

  it('an unexpected close while live → error/dropped', async () => {
    const t = setup();
    await live(t);
    t.sockets[0].serverClose(1006);
    expect(last(t.states)).toEqual(['error', 'dropped']);
  });

  it('error event before open → error/unavailable, and the later close does not re-report', async () => {
    const t = setup();
    await t.session.start();
    const socket = t.sockets[0];
    socket.error();
    expect(last(t.states)).toEqual(['error', 'unavailable']);
    const n = t.states.length;
    socket.serverClose(1006);
    expect(t.states.length).toBe(n);
  });

  it('error event while live → error/dropped', async () => {
    const t = setup();
    await live(t);
    t.sockets[0].error();
    expect(last(t.states)).toEqual(['error', 'dropped']);
  });

  it('clear frame flushes playback (barge-in)', async () => {
    const t = setup();
    await live(t);
    t.sockets[0].message({ type: 'clear' });
    expect(t.audioOut.flush).toHaveBeenCalledTimes(1);
  });

  it('call_ended from the agent → ended/agent; with time_limit → ended/time-limit', async () => {
    const a = setup();
    await live(a);
    a.sockets[0].message({ type: 'call_ended', reason: 'agent_hangup' });
    expect(last(a.states)).toEqual(['ended', 'agent']);

    const b = setup();
    await live(b);
    b.sockets[0].message({ type: 'call_ended', reason: 'time_limit' });
    expect(last(b.states)).toEqual(['ended', 'time-limit']);
  });

  it('a server error frame → error/unavailable', async () => {
    const t = setup();
    await live(t);
    t.sockets[0].message({ type: 'error', message: 'nope' });
    expect(last(t.states)).toEqual(['error', 'unavailable']);
  });

  it('ignores non-JSON and unknown frames', async () => {
    const t = setup();
    await live(t);
    t.sockets[0].onmessage!({ data: 'not json' });
    t.sockets[0].message({ type: 'something-new' });
    expect(t.session.state).toBe('live');
  });

  it('mic frames go out as {type:"audio", pcm} only once the socket is open', async () => {
    const t = setup();
    await t.session.start();
    t.frame(new Int16Array([1, -1, 256]).buffer);
    expect(t.sockets[0].sent).toEqual([]);
    t.sockets[0].open();
    t.frame(new Int16Array([1, -1, 256]).buffer);
    expect(t.sockets[0].sent).toEqual([{ type: 'audio', pcm: 'AQD//wAB' }]);
  });

  it('mute sends zero-filled frames of the same length and keeps the socket open', async () => {
    const t = setup();
    await live(t);
    t.session.setMuted(true);
    t.frame(new Int16Array(320).fill(1234).buffer);
    expect(t.sockets[0].sent.length).toBe(1);
    const muted = new Int16Array(base64ToArrayBuffer(t.sockets[0].sent[0].pcm));
    expect(muted.length).toBe(320);
    expect(muted.every((v) => v === 0)).toBe(true);
    expect(t.sockets[0].close).not.toHaveBeenCalled();
    expect(t.session.state).toBe('live');
    t.session.setMuted(false);
    t.frame(new Int16Array(320).fill(1234).buffer);
    const live2 = new Int16Array(base64ToArrayBuffer(t.sockets[0].sent[1].pcm));
    expect(live2[0]).toBe(1234);
  });

  it('a malformed audio frame is dropped; the call stays live and the next frame plays', async () => {
    const t = setup();
    await live(t);
    t.sockets[0].message({ type: 'audio', pcm: '%%% not base64 %%%', sample_rate: 24000 });
    expect(t.session.state).toBe('live');
    t.audioOut.play.mockImplementationOnce(() => {
      throw new Error('bad rate');
    });
    t.sockets[0].message({ type: 'audio', pcm: 'AQD//wAB', sample_rate: -1 });
    expect(t.session.state).toBe('live');
    t.sockets[0].message({ type: 'audio', pcm: 'AQD//wAB', sample_rate: 24000 });
    expect(t.audioOut.play).toHaveBeenCalledTimes(2);
    expect(Array.from(new Int16Array(t.audioOut.play.mock.calls[1][0]))).toEqual([1, -1, 256]);
  });

  it('microphone rejected with NotFoundError → error/no-mic, no socket ever created', async () => {
    const t = setup({ micError: Object.assign(new Error('x'), { name: 'NotFoundError' }) });
    await t.session.start();
    expect(last(t.states)).toEqual(['error', 'no-mic']);
    expect(t.deps.createSocket).not.toHaveBeenCalled();
    expect(t.audioIn.stop).toHaveBeenCalled();
    expect(t.audioOut.stop).toHaveBeenCalled();
  });

  it('microphone blocked → error/mic-blocked', async () => {
    const t = setup({ micError: Object.assign(new Error('x'), { name: 'NotAllowedError' }) });
    await t.session.start();
    expect(last(t.states)).toEqual(['error', 'mic-blocked']);
  });

  it('VoiceNotSupportedError from audio in → error/not-supported', async () => {
    const t = setup({ micError: Object.assign(new Error('x'), { name: 'VoiceNotSupportedError' }) });
    await t.session.start();
    expect(last(t.states)).toEqual(['error', 'not-supported']);
    expect(t.deps.createSocket).not.toHaveBeenCalled();
  });

  it('Android Meta in-app browser → error/in-app-browser before asking for the mic', async () => {
    const t = setup({ blockedInApp: true });
    await t.session.start();
    expect(t.states).toEqual([['error', 'in-app-browser']]);
    expect(t.audioIn.start).not.toHaveBeenCalled();
    expect(t.deps.createSocket).not.toHaveBeenCalled();
    expect(t.audioIn.stop).toHaveBeenCalled();
  });

  it('end() while the mic prompt is open: no socket, ended/visitor, audio in stopped', async () => {
    const t = setup({ holdMic: true });
    const p = t.session.start();
    t.session.end();
    expect(last(t.states)).toEqual(['ended', 'visitor']);
    t.releaseMic();
    await p;
    expect(t.deps.createSocket).not.toHaveBeenCalled();
    expect(t.audioIn.stop.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(t.session.state).toBe('ended');
  });

  it('end() before start() → ended/visitor and start() afterwards does nothing', async () => {
    const t = setup();
    t.session.end();
    await t.session.start();
    expect(t.audioIn.start).not.toHaveBeenCalled();
    expect(t.audioIn.stop).toHaveBeenCalled();
  });

  it('onTick counts down from init.maxCallSeconds and stops after the call', async () => {
    const t = setup();
    await live(t);
    expect(t.ticks).toEqual([180]);
    t.advance(1000);
    t.advance(1000);
    expect(t.ticks).toEqual([180, 179, 178]);
    t.session.end();
    t.advance(5000);
    expect(t.ticks).toEqual([180, 179, 178]);
  });

  it('onTick never goes below zero', async () => {
    const t = setup();
    await live(t);
    t.advance(200_000);
    expect(last(t.ticks)).toBe(0);
    expect(Math.min(...t.ticks)).toBe(0);
  });
});

it('relays only the active booking, including a synchronous host reply, and stops on hangup', async () => {
  const t = setup({ booking: true });
  await live(t);
  const socket = t.sockets[0];
  const request = { type: 'show_booking', request_id: 'one', name: 'Demo', email: 'a@example.test', booking_token: 'secret' };
  const loaded = { type: 'booking_status', request_id: 'one', status: 'loaded' };
  const booked = { ...loaded, status: 'booked', uid: 'u', start_iso: '2026-12-15T14:00:00Z', time_zone: 'UTC' };
  const reply = (detail: unknown) => window.dispatchEvent(new CustomEvent('memox-chat:booking-status', { detail }));
  const shown = vi.fn(() => reply(loaded));
  window.addEventListener('memox-chat:show-booking', shown, { once: true });
  socket.message(request);
  socket.message({ ...request, request_id: 'two' });
  reply(booked);
  reply({ ...booked, request_id: 'two', status: 'invalid' });
  reply({ ...booked, request_id: 'two', text: 'ignored' });
  socket.message({ ...request, request_id: 'three' });
  t.session.end();
  reply({ ...loaded, request_id: 'three' });
  expect(shown).toHaveBeenCalledOnce();
  expect(socket.sent).toEqual([loaded, { ...booked, request_id: 'two' }, { type: 'end' }]);
  expect(t.lines).toEqual([]);
});

it('does not relay voice booking data without host opt-in', async () => {
  const t = setup();
  await live(t);
  const shown = vi.fn();
  window.addEventListener('memox-chat:show-booking', shown);
  t.sockets[0].message({ type: 'show_booking', request_id: 'a', name: 'Demo', email: 'a@example.test', booking_token: 'secret' });
  window.removeEventListener('memox-chat:show-booking', shown);
  t.session.end();
  expect(shown).not.toHaveBeenCalled();
});
