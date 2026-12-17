/**
 * With no voice.widget === true in /embed/init, the widget makes exactly the
 * requests it made before voice existed and builds the same header DOM.
 * Uses the REAL fetchInitConfig and a stubbed global fetch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./analytics/posthog', () => ({
  init: vi.fn(),
  capture: vi.fn(),
  identify: vi.fn(),
  group: vi.fn(),
  setExperimentTags: vi.fn(),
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
      connect: vi.fn(),
      send: vi.fn(),
      close: vi.fn(),
    };
  }),
}));
vi.mock('./connection/embed-config-listener', () => ({
  startEmbedConfigListener: vi.fn().mockReturnValue({ stop: vi.fn() }),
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

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

async function bootWith(voice: unknown): Promise<{ requests: string[]; actions: string[] }> {
  vi.resetModules();
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  localStorage.clear();
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push(`${init?.method ?? 'GET'} ${url}`);
      return new Response(
        JSON.stringify({ token: 't', config: { title: 'Acme' }, ...(voice === undefined ? {} : { voice }) }),
        { status: 200 },
      );
    }),
  );
  (window as any).MemoxChatConfig = { embedId: 'emb_test', apiBase: 'https://hub.test', leadCapture: false };
  await import('./index');
  await flush();
  const root = document.getElementById('memox-chat-embed-host')!.shadowRoot!;
  const actions = Array.from(root.querySelectorAll('.mcx-header-actions > *')).map((e) => e.getAttribute('title') ?? '');
  return { requests, actions };
}

beforeEach(() => {
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn() }, configurable: true });
  (window as any).AudioContext = vi.fn();
});
afterEach(() => {
  (window as any).MemoxChatWidget?.destroy();
  vi.unstubAllGlobals();
});

describe('widget without voice is unchanged', () => {
  it('no voice block and widget:false produce the same requests and header as each other, and no call button', async () => {
    const none = await bootWith(undefined);
    const off = await bootWith({ voice_ws_url: 'wss://h/ws', max_call_seconds: 60, widget: false, recorded: false });
    expect(none.requests).toEqual(['POST https://hub.test/api/v1/embed/init/']);
    expect(off.requests).toEqual(none.requests);
    expect(none.actions).toEqual(['Clear chat history', 'Clear session & restart', 'Close chat']);
    expect(off.actions).toEqual(none.actions);
  });

  it('widget:true adds only the button; still no extra request until the visitor taps', async () => {
    const on = await bootWith({ voice_ws_url: 'wss://h/ws', max_call_seconds: 60, widget: true, recorded: false });
    expect(on.requests).toEqual(['POST https://hub.test/api/v1/embed/init/']);
    expect(on.actions).toEqual(['Clear chat history', 'Clear session & restart', 'Call Acme', 'Close chat']);
    expect(document.querySelector('script[src*="chat-embed-voice"]')).toBeNull();
  });
});
