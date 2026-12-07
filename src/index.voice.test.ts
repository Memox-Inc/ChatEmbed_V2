/**
 * Voice call button and wiring in the chat bundle (MMX-1807, W7).
 * The voice bundle itself is mocked: we assert what the chat side does around it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  fetchInitConfig: vi.fn(),
  fetchVoiceInit: vi.fn(),
  loadVoiceModule: vi.fn(),
  postEmbedEvent: vi.fn(),
  wsClose: vi.fn(),
  startCall: vi.fn(),
  handleEnd: vi.fn(),
  resume: vi.fn(),
  audioCtor: vi.fn(),
  audioClose: vi.fn(),
}));

vi.mock('./connection/init', () => ({
  fetchInitConfig: m.fetchInitConfig,
  fetchVoiceInit: m.fetchVoiceInit,
  EmbedInitError: class extends Error {},
  normalizeServerConfig: (x: unknown) => x,
}));
vi.mock('./voice/loader', () => ({ loadVoiceModule: m.loadVoiceModule }));
vi.mock('./analytics/embed-events', () => ({ postEmbedEvent: m.postEmbedEvent }));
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
  WebSocketManager: vi.fn().mockImplementation(() => ({
    connected: false,
    readyState: 1,
    connect: vi.fn(),
    send: vi.fn(),
    close: m.wsClose,
  })),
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
const PAGE_INIT = { wsUrl: 'wss://hub/old', maxCallSeconds: 180, widget: true, recorded: false };
const FRESH = (n: number) => ({ wsUrl: `wss://hub/fresh-${n}`, maxCallSeconds: 180, widget: true, recorded: true });

let root: ShadowRoot;
const callBtn = () => root.querySelector<HTMLButtonElement>('.mcx-header-actions button[aria-label]');
const messages = () => root.querySelector<HTMLElement>('.mcx-messages')!;

async function boot(opts: { voiceInit?: unknown; voice?: 'auto' | 'off' } = {}) {
  vi.resetModules();
  m.fetchInitConfig.mockResolvedValue({
    title: 'Acme',
    ...(opts.voiceInit !== undefined ? { voiceInit: opts.voiceInit } : {}),
  });
  (window as any).MemoxChatConfig = {
    embedId: 'emb_test',
    apiBase: 'https://hub.test',
    leadCapture: false,
    ...(opts.voice ? { voice: opts.voice } : {}),
  };
  await import('./index');
  await flush();
  root = document.getElementById('memox-chat-embed-host')!.shadowRoot!;
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  const tag = document.createElement('script');
  tag.src = 'https://cdn.test/gh/Memox-Inc/ChatEmbed_V2@v3/dist/chat-embed.js';
  document.head.appendChild(tag);
  localStorage.clear();
  Object.values(m).forEach((f) => f.mockReset());
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn() }, configurable: true });
  m.audioCtor.mockImplementation(function (this: any) {
    this.resume = m.resume;
    this.close = m.audioClose;
  });
  (window as any).AudioContext = m.audioCtor;
  m.handleEnd.mockReset();
  m.startCall.mockImplementation(() => ({ end: m.handleEnd }));
  m.loadVoiceModule.mockResolvedValue({ startCall: m.startCall });
  let n = 0;
  m.fetchVoiceInit.mockImplementation(async () => FRESH(++n));
});

afterEach(() => {
  (window as any).MemoxChatWidget?.destroy();
});

describe('call button gate', () => {
  it('no voice block: no button, no voice request, no voice script', async () => {
    await boot();
    expect(callBtn()).toBeNull();
    expect(m.fetchVoiceInit).not.toHaveBeenCalled();
    expect(m.loadVoiceModule).not.toHaveBeenCalled();
  });

  it('widget false: no button', async () => {
    await boot({ voiceInit: { ...PAGE_INIT, widget: false } });
    expect(callBtn()).toBeNull();
  });

  it("voice: 'off' hides the button even when widget is true", async () => {
    await boot({ voiceInit: PAGE_INIT, voice: 'off' });
    expect(callBtn()).toBeNull();
  });

  it('widget true: a real button with aria-label Call {name}, before the close button', async () => {
    await boot({ voiceInit: PAGE_INIT });
    const b = callBtn()!;
    expect(b.tagName).toBe('BUTTON');
    expect(b.getAttribute('aria-label')).toBe('Call Acme');
    expect(b.querySelector('svg')).not.toBeNull();
    expect(b.nextElementSibling?.getAttribute('title')).toBe('Close chat');
  });

  it('insecure context or no audio support: no button', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    await boot({ voiceInit: PAGE_INIT });
    expect(callBtn()).toBeNull();
  });

  it('page load alone makes no voice request and loads no voice script', async () => {
    await boot({ voiceInit: PAGE_INIT });
    expect(m.fetchVoiceInit).not.toHaveBeenCalled();
    expect(m.loadVoiceModule).not.toHaveBeenCalled();
  });
});

describe('tap', () => {
  it('gesture rule: unlocks audio, shows the connecting shell and fires both loads before any await', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click(); // no await after this line
    expect(m.audioCtor).toHaveBeenCalledTimes(1);
    expect(m.resume).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.mcx-call-host')!.textContent).toContain('Calling…');
    expect(m.fetchVoiceInit).toHaveBeenCalledTimes(1);
    expect(m.loadVoiceModule).toHaveBeenCalledTimes(1);
    expect(messages().style.display).toBe('none');
  });

  it('every tap fetches a fresh init and passes the NEW wsUrl to startCall', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    expect(m.fetchVoiceInit).toHaveBeenCalledWith('emb_test', 'https://hub.test');
    expect(m.startCall.mock.calls[0][0].init.wsUrl).toBe('wss://hub/fresh-1');
    expect(m.startCall.mock.calls[0][0].businessName).toBe('Acme');
    m.startCall.mock.calls[0][0].onClose();
    callBtn()!.click();
    await flush();
    expect(m.fetchVoiceInit).toHaveBeenCalledTimes(2);
    expect(m.startCall.mock.calls[1][0].init.wsUrl).toBe('wss://hub/fresh-2');
    expect(m.startCall.mock.calls.map((c) => c[0].init.wsUrl)).not.toContain('wss://hub/old');
  });

  it('hides the message list and input (not removed) and restores them on close, focusing the call button', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    expect(messages().style.display).toBe('none');
    expect(messages().isConnected).toBe(true);
    expect(root.querySelector('.mcx-call-host')).not.toBeNull();
    m.startCall.mock.calls[0][0].onClose();
    expect(messages().style.display).toBe('');
    expect(root.querySelector('.mcx-call-host')).toBeNull();
    expect(root.activeElement).toBe(callBtn());
  });

  it('the chat WebSocket is not closed by starting a call', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    expect(m.wsClose).not.toHaveBeenCalled();
  });

  it('loader rejects: shows the load-failed copy; Back to chat restores the list', async () => {
    m.loadVoiceModule.mockRejectedValue(new Error('nope'));
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    const host = root.querySelector('.mcx-call-host')!;
    expect(host.textContent).toContain("Couldn't start the call");
    expect(host.textContent).toContain('Please try again.');
    expect(host.textContent).not.toMatch(/\b4\d{3}\b/);
    const back = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Back to chat')!;
    back.click();
    expect(root.querySelector('.mcx-call-host')).toBeNull();
    expect(messages().style.display).toBe('');
  });

  it("passes the chat script's own url (found in the page) to the loader", async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    expect(m.loadVoiceModule).toHaveBeenCalledWith('https://cdn.test/gh/Memox-Inc/ChatEmbed_V2@v3/dist/chat-embed.js');
  });

  it('init fetch returns null: same failure copy, startCall never runs', async () => {
    m.fetchVoiceInit.mockResolvedValue(null);
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    expect(root.querySelector('.mcx-call-host')!.textContent).toContain("Couldn't start the call");
    expect(m.startCall).not.toHaveBeenCalled();
  });

  it('onRetry starts a new call with a fresh init', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    m.startCall.mock.calls[0][0].onRetry();
    await flush();
    expect(m.fetchVoiceInit).toHaveBeenCalledTimes(2);
    expect(m.startCall).toHaveBeenCalledTimes(2);
    expect(messages().style.display).toBe('none');
  });
});

describe('ending the call from outside', () => {
  it('closing the widget during a call calls CallHandle.end() and restores the chat', async () => {
    await boot({ voiceInit: PAGE_INIT });
    (window as any).openChat();
    callBtn()!.click();
    await flush();
    (window as any).closeChat();
    expect(m.handleEnd).toHaveBeenCalledTimes(1);
    expect(messages().style.display).toBe('');
  });

  it('destroy() during a call calls CallHandle.end()', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    (window as any).MemoxChatWidget.destroy();
    expect(m.handleEnd).toHaveBeenCalledTimes(1);
  });
});

describe('events and the silent retry', () => {
  it('forwards onEvent to postEmbedEvent with the same name and props', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    const { onEvent } = m.startCall.mock.calls[0][0];
    onEvent('voice_call_started', {});
    onEvent('voice_call_ended', { seconds: 42, reason: 'visitor' });
    expect(m.postEmbedEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'voice_call_started', embedId: 'emb_test', metadata: {} }),
    );
    expect(m.postEmbedEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'voice_call_ended', metadata: { seconds: 42, reason: 'visitor' } }),
    );
  });

  it('unavailable within 2 s on the first attempt: one silent retry with a fresh init, failure not forwarded', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    m.startCall.mock.calls[0][0].onEvent('voice_call_failed', { reason: 'unavailable', ms: 400 });
    await flush();
    expect(m.handleEnd).toHaveBeenCalledTimes(1);
    expect(m.fetchVoiceInit).toHaveBeenCalledTimes(2);
    expect(m.startCall).toHaveBeenCalledTimes(2);
    expect(m.startCall.mock.calls[1][0].init.wsUrl).toBe('wss://hub/fresh-2');
    expect(m.postEmbedEvent).not.toHaveBeenCalled();
    // second failure is final: forwarded, no third attempt
    m.startCall.mock.calls[1][0].onEvent('voice_call_failed', { reason: 'unavailable', ms: 300 });
    await flush();
    expect(m.startCall).toHaveBeenCalledTimes(2);
    expect(m.postEmbedEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'voice_call_failed', metadata: { reason: 'unavailable', ms: 300 } }),
    );
  });

  it('unavailable after 2 s, or any other reason: no retry', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    const { onEvent } = m.startCall.mock.calls[0][0];
    onEvent('voice_call_failed', { reason: 'unavailable', ms: 2500 });
    onEvent('voice_call_failed', { reason: 'busy', ms: 100 });
    await flush();
    expect(m.startCall).toHaveBeenCalledTimes(1);
    expect(m.postEmbedEvent).toHaveBeenCalledTimes(2);
  });
});
