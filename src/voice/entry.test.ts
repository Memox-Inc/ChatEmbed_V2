import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sessionApi = { start: vi.fn(() => Promise.resolve()), end: vi.fn(), setMuted: vi.fn(), state: 'idle' };
let sessionOpts: any;
vi.mock('./session', () => ({
  createCallSession: vi.fn((o: unknown) => {
    sessionOpts = o;
    return sessionApi;
  }),
  defaultSessionDeps: vi.fn(() => ({ fresh: true })),
}));

import { startCall } from './entry';
import { createCallSession, defaultSessionDeps } from './session';

const init = { wsUrl: 'wss://x/ws', maxCallSeconds: 180, widget: true, recorded: true };

function opts(container: HTMLElement) {
  return { container, init, businessName: 'Acme', onClose: vi.fn(), onRetry: vi.fn(), onEvent: vi.fn() };
}

describe('startCall', () => {
  let container: HTMLElement;
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('creates a fresh deps object and starts the session synchronously', () => {
    startCall(opts(container));
    expect(defaultSessionDeps).toHaveBeenCalledTimes(1);
    expect(sessionApi.start).toHaveBeenCalledTimes(1);
    startCall(opts(container));
    expect(defaultSessionDeps).toHaveBeenCalledTimes(2);
  });

  it('hands the tap-created audio context to the session deps', () => {
    const ctx = {} as AudioContext;
    startCall({ ...opts(container), audioContext: ctx });
    expect(defaultSessionDeps).toHaveBeenCalledWith(ctx);
  });

  it('end() before live reports a cancellation and leaves focus alone', () => {
    const o = opts(container);
    const h = startCall(o);
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    sessionApi.end.mockImplementationOnce(() => sessionOpts.onState('ended', 'visitor'));
    h.end();
    expect(o.onEvent).toHaveBeenCalledWith('voice_call_failed', expect.objectContaining({ reason: 'cancelled' }));
    expect(document.activeElement).toBe(outside);
  });

  it('mounts the screen and injects the styles once into a shadow root', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'closed' });
    const c = document.createElement('div');
    root.appendChild(c);
    startCall(opts(c));
    startCall(opts(c));
    expect(c.querySelector('.mcxv-screen')).not.toBeNull();
    expect(root.querySelectorAll('#mcxv-styles')).toHaveLength(1);
  });

  it('end() ends the session and unmounts; second end is harmless', () => {
    const h = startCall(opts(container));
    h.end();
    expect(sessionApi.end).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.mcxv-screen')).toBeNull();
    h.end();
    expect(sessionApi.end).toHaveBeenCalledTimes(1);
  });

  it('state, transcript and tick from the session reach the screen', () => {
    startCall(opts(container));
    sessionOpts.onState('live');
    sessionOpts.onTranscript({ speaker: 'agent', text: 'Hi' });
    sessionOpts.onTick(170);
    expect(container.querySelector('[role="timer"]')!.textContent).toBe('0:10');
    expect(container.querySelector('.mcxv-msg')!.textContent).toBe('Hi');
    expect(createCallSession).toHaveBeenCalled();
  });

  it('Back to chat ends the call and calls onClose; Call again calls onRetry', () => {
    const o = opts(container);
    startCall(o);
    sessionOpts.onState('ended', 'visitor');
    (container.querySelectorAll('button')[0] as HTMLButtonElement).click();
    expect(o.onClose).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.mcxv-screen')).toBeNull();
    const o2 = opts(container);
    startCall(o2);
    sessionOpts.onState('ended', 'visitor');
    (container.querySelectorAll('button')[1] as HTMLButtonElement).click();
    expect(o2.onRetry).toHaveBeenCalledTimes(1);
  });
});
