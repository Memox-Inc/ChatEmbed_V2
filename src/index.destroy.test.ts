/**
 * destroy() tears down live connections — MMX-928.
 *
 * Bug: `window.MemoxChatWidget.destroy()` removed listeners and the shadow
 * host but never closed the app WebSocket or stopped the embed-config
 * listener. The zombie instance kept receiving frames and wrote them into the
 * shared localStorage message array, so a freshly booted widget showed every
 * streamed token twice.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const wsClose = vi.fn();
const wsConnect = vi.fn();
const listenerStop = vi.fn();

vi.mock('./connection/init', () => ({
  fetchInitConfig: vi.fn().mockResolvedValue({}),
}));

vi.mock('./analytics/posthog', () => ({
  init: vi.fn(),
  capture: vi.fn(),
  identify: vi.fn(),
  group: vi.fn(),
  __resetForTesting: vi.fn(),
}));

vi.mock('./connection/api-client', () => ({
  validateSession: vi.fn().mockResolvedValue('valid'),
  createVisitor: vi.fn().mockResolvedValue({ id: 'v_test', name: 'Test' }),
}));

vi.mock('./connection/websocket-manager', () => ({
  WebSocketManager: vi.fn().mockImplementation(function () {
    return {
      connected: false,
      readyState: 1,
      connect: wsConnect,
      send: vi.fn(),
      close: wsClose,
    };
  }),
}));

vi.mock('./connection/embed-config-listener', () => ({
  startEmbedConfigListener: vi.fn().mockReturnValue({ stop: listenerStop }),
}));

vi.mock('./ui/shadow-host', () => ({
  createShadowHost: () => {
    const host = document.createElement('div');
    host.id = 'memox-chat-embed-host';
    const root = host.attachShadow({ mode: 'open' });
    document.body.appendChild(host);
    return { host, root };
  },
  createInlineShadowHost: (parent: HTMLElement) => {
    const host = document.createElement('div');
    host.id = 'memox-chat-embed-host';
    const root = host.attachShadow({ mode: 'open' });
    parent.appendChild(host);
    return { host, root };
  },
}));

window.MemoxChatConfig = {
  embedId: 'emb_destroy_test',
  leadCapture: false,
} as unknown as typeof window.MemoxChatConfig;

describe('destroy() (MMX-928)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    wsConnect.mockClear();
    wsClose.mockClear();
    listenerStop.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.querySelectorAll('#memox-chat-embed-host').forEach((el) => el.remove());
    localStorage.clear();
  });

  it('closes the app WebSocket and stops the embed-config listener', async () => {
    await import('./index');
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);

    const widget = (window as unknown as { MemoxChatWidget?: { destroy: () => void } })
      .MemoxChatWidget;
    expect(widget, 'MemoxChatWidget is exposed after init').toBeTruthy();
    expect(wsClose).not.toHaveBeenCalled();
    expect(listenerStop).not.toHaveBeenCalled();

    widget!.destroy();

    expect(wsClose, 'app WebSocket closed').toHaveBeenCalledTimes(1);
    expect(listenerStop, 'embed-config listener stopped').toHaveBeenCalledTimes(1);
    expect(document.querySelector('#memox-chat-embed-host'), 'host removed').toBeNull();
  });

  it('does not reconnect or change storage when a visitor lookup finishes after destroy', async () => {
    const api = await import('./connection/api-client');
    let resolve!: (value: { id: number; name: string }) => void;
    vi.mocked(api.createVisitor).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    await import('./index');
    await vi.advanceTimersByTimeAsync(0);
    window.MemoxChatWidget!.destroy();
    localStorage.setItem('simple-chat-session', JSON.stringify({ chatID: 'other', visitorInfo: { id: 2 } }));
    resolve({ id: 1, name: 'late' });
    await vi.advanceTimersByTimeAsync(500);
    expect(wsConnect).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('simple-chat-session')!).visitorInfo.id).toBe(2);
  });

  it('drops a delayed validation result after destroy', async () => {
    const api = await import('./connection/api-client');
    let resolve!: (value: 'orphaned') => void;
    vi.mocked(api.validateSession).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    localStorage.setItem('simple-chat-session', JSON.stringify({ chatID: 'chat', visitorInfo: { id: 1 } }));
    localStorage.setItem('simple-chat-messages', JSON.stringify([{ text: 'hello', sender: 'user' }]));
    await import('./index');
    await vi.advanceTimersByTimeAsync(0);
    window.MemoxChatWidget!.destroy();
    resolve('orphaned');
    await vi.advanceTimersByTimeAsync(500);
    expect(wsConnect).not.toHaveBeenCalled();
    expect(localStorage.getItem('simple-chat-session')).toContain('chat');
  });
});

it('holds the first text until the actual chat socket has sent the ticket', async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const previous = window.MemoxChatConfig;
  let resolve!: (ticket: string) => void;
  const send = vi.fn();
  class Socket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 1;
    send = send;
    onopen?: () => void;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
  }
  try {
    vi.stubGlobal('WebSocket', Socket);
    const actual = await vi.importActual<typeof import('./connection/websocket-manager')>('./connection/websocket-manager');
    const mock = await import('./connection/websocket-manager');
    vi.mocked(mock.WebSocketManager).mockImplementationOnce(function (...args) {
      return new actual.WebSocketManager(...args);
    });
    window.MemoxChatConfig = {
      ...previous,
      getRileyTicket: () => new Promise<string>((r) => { resolve = r; }),
    };
    await import('./index');
    await vi.advanceTimersByTimeAsync(0);
    const input = document.querySelector('#memox-chat-embed-host')!.shadowRoot!.querySelector('textarea')!;
    input.value = 'first';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.advanceTimersByTimeAsync(650);
    expect(send).not.toHaveBeenCalled();
    resolve('proof');
    await vi.advanceTimersByTimeAsync(200);
    expect(send.mock.calls.map(([s]) => JSON.parse(s))).toEqual([
      { type: 'riley_start', riley_ticket: 'proof' },
      { message: 'first', message_type: 'text', room_name: expect.any(String) },
    ]);
  } finally {
    window.MemoxChatWidget?.destroy();
    window.MemoxChatConfig = previous;
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
