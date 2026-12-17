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
  chats: [] as { receive(data: unknown): void; send: ReturnType<typeof vi.fn> }[],
  startCall: vi.fn(),
  handleEnd: vi.fn(),
  resume: vi.fn(),
  audioCtor: vi.fn(),
  audioClose: vi.fn(),
  capture: vi.fn(),
  ctxs: [] as any[],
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
  capture: m.capture,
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
  WebSocketManager: vi.fn().mockImplementation(function (_config, receive) {
    const send = vi.fn();
    m.chats.push({ receive, send });
    return {
      connected: false,
      readyState: 1,
      connect: vi.fn(),
      send,
      close: m.wsClose,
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
const PAGE_INIT = { wsUrl: 'wss://hub/old', maxCallSeconds: 180, widget: true, recorded: false };
const FRESH = (n: number) => ({ wsUrl: `wss://hub/fresh-${n}`, maxCallSeconds: 180, widget: true, recorded: true });

let root: ShadowRoot;
const callBtn = () => root.querySelector<HTMLButtonElement>('.mcx-header-actions button[aria-label]');
const messages = () => root.querySelector<HTMLElement>('.mcx-messages')!;

async function boot(opts: { getRileyTicket?: () => Promise<string>; voiceInit?: unknown; voice?: 'auto' | 'off' } = {}) {
  vi.resetModules();
  m.fetchInitConfig.mockResolvedValue({
    title: 'Acme',
    welcomeMessage: 'Cold welcome',
    ...(opts.voiceInit !== undefined ? { voiceInit: opts.voiceInit } : {}),
  });
  (window as any).MemoxChatConfig = {
    embedId: 'emb_test',
    apiBase: 'https://hub.test',
    leadCapture: false,
    getRileyTicket: opts.getRileyTicket,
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
  Object.values(m).forEach((f) => typeof f === 'function' && (f as any).mockReset());
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn() }, configurable: true });
  m.ctxs = [];
  m.chats = [];
  m.audioCtor.mockImplementation(function (this: any, opts?: unknown) {
    this.opts = opts;
    this.state = 'running';
    this.resume = m.resume;
    this.close = m.audioClose;
    m.ctxs.push(this);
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
  it('forwards the host ticket provider for each call', async () => {
    const getRileyTicket = async () => 'private-ticket';
    await boot({ voiceInit: PAGE_INIT, getRileyTicket });
    callBtn()!.click();
    expect(m.fetchVoiceInit).toHaveBeenCalledWith('emb_test', 'https://hub.test', getRileyTicket);
  });

  it('gesture rule: unlocks audio, shows the connecting shell and fires both loads before any await', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click(); // no await after this line
    expect(m.audioCtor).toHaveBeenCalledTimes(1);
    expect(m.audioCtor).toHaveBeenCalledWith({ sampleRate: 16000 });
    expect(m.resume).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.mcx-call-host')!.textContent).toContain('Calling…');
    expect(m.fetchVoiceInit).toHaveBeenCalledTimes(1);
    expect(m.loadVoiceModule).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.mcx-widget')!.classList.contains('mcx-widget--calling')).toBe(true);
  });

  it('every tap fetches a fresh init and passes the NEW wsUrl to startCall', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    expect(m.fetchVoiceInit).toHaveBeenCalledWith('emb_test', 'https://hub.test', undefined);
    expect(m.startCall.mock.calls[0][0].init.wsUrl).toBe('wss://hub/fresh-1');
    expect(m.startCall.mock.calls[0][0].businessName).toBe('Acme');
    m.startCall.mock.calls[0][0].onClose();
    callBtn()!.click();
    await flush();
    expect(m.fetchVoiceInit).toHaveBeenCalledTimes(2);
    expect(m.startCall.mock.calls[1][0].init.wsUrl).toBe('wss://hub/fresh-2');
    expect(m.startCall.mock.calls.map((c) => c[0].init.wsUrl)).not.toContain('wss://hub/old');
  });

  it('marks the panel as calling (CSS hides the chat, nothing removed) and restores it on close, focusing the call button', async () => {
    await boot({ voiceInit: PAGE_INIT });
    const widget = root.querySelector('.mcx-widget')!;
    callBtn()!.click();
    await flush();
    expect(widget.classList.contains('mcx-widget--calling')).toBe(true);
    expect(messages().isConnected).toBe(true);
    expect(root.querySelector('.mcx-call-host')).not.toBeNull();
    // refresh / clear-session are disabled during the call, close stays usable
    const btns = Array.from(root.querySelectorAll('.mcx-header-btn'));
    expect(btns.filter((b) => b.classList.contains('mcx-header-btn--disabled'))).toHaveLength(2);
    m.startCall.mock.calls[0][0].onClose();
    expect(widget.classList.contains('mcx-widget--calling')).toBe(false);
    expect(root.querySelectorAll('.mcx-header-btn--disabled')).toHaveLength(0);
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
    const text = root.querySelector('.mcx-call-host')!.textContent!;
    expect(text).toContain('Calls are not available right now');
    expect(text).toContain('You can keep chatting here.');
    expect(text).not.toContain("Couldn't start");
    expect(m.startCall).not.toHaveBeenCalled();
    expect(m.capture).toHaveBeenCalledWith('voice_call_failed', expect.objectContaining({ reason: 'unavailable' }));
  });

  it('init without widget:true gets the same unavailable wording', async () => {
    m.fetchVoiceInit.mockResolvedValue({ ...FRESH(1), widget: false });
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    expect(root.querySelector('.mcx-call-host')!.textContent).toContain('Calls are not available right now');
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
    expect(root.querySelector('.mcx-widget')!.classList.contains('mcx-widget--calling')).toBe(true);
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
  it('forwards onEvent to PostHog only, never to the hub events endpoint', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    const { onEvent } = m.startCall.mock.calls[0][0];
    onEvent('voice_call_started', {});
    onEvent('voice_call_ended', { seconds: 42, reason: 'visitor' });
    expect(m.capture).toHaveBeenCalledWith('voice_call_started', {});
    expect(m.capture).toHaveBeenCalledWith('voice_call_ended', { seconds: 42, reason: 'visitor' });
    expect(m.postEmbedEvent).not.toHaveBeenCalled();
  });

  it('close code 4404 on the first attempt: one silent retry with a fresh init, same context, failure not forwarded', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    const first = m.startCall.mock.calls[0][0];
    first.onEvent('voice_call_failed', { reason: 'unavailable', ms: 5000, code: 4404 });
    await flush();
    expect(m.handleEnd).toHaveBeenCalledTimes(1);
    expect(m.fetchVoiceInit).toHaveBeenCalledTimes(2);
    expect(m.startCall).toHaveBeenCalledTimes(2);
    expect(m.startCall.mock.calls[1][0].init.wsUrl).toBe('wss://hub/fresh-2');
    expect(m.startCall.mock.calls[1][0].audioContext).toBe(first.audioContext);
    expect(m.audioCtor).toHaveBeenCalledTimes(1);
    expect(m.capture).not.toHaveBeenCalledWith('voice_call_failed', expect.anything());
    // second 4404 is final: forwarded, no third attempt
    m.startCall.mock.calls[1][0].onEvent('voice_call_failed', { reason: 'unavailable', ms: 300, code: 4404 });
    await flush();
    expect(m.startCall).toHaveBeenCalledTimes(2);
    expect(m.capture).toHaveBeenCalledWith('voice_call_failed', expect.objectContaining({ code: 4404 }));
  });

  it.each([4402, 4403, 4429, 4500, undefined])(
    'close code %s (or none) shows its copy at once: no second token, no second socket',
    async (code) => {
      await boot({ voiceInit: PAGE_INIT });
      callBtn()!.click();
      await flush();
      const props: Record<string, unknown> = { reason: 'unavailable', ms: 100 };
      if (code !== undefined) props.code = code;
      m.startCall.mock.calls[0][0].onEvent('voice_call_failed', props);
      await flush();
      expect(m.fetchVoiceInit).toHaveBeenCalledTimes(1);
      expect(m.startCall).toHaveBeenCalledTimes(1);
      expect(m.handleEnd).not.toHaveBeenCalled();
      expect(m.capture).toHaveBeenCalledWith('voice_call_failed', props);
    },
  );
});

describe('audio context ownership', () => {
  it('exactly one AudioContext per call; startCall gets that very instance; closed when the screen closes', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    expect(m.audioCtor).toHaveBeenCalledTimes(1);
    expect(m.startCall.mock.calls[0][0].audioContext).toBe(m.ctxs[0]);
    expect(m.audioClose).not.toHaveBeenCalled();
    m.startCall.mock.calls[0][0].onClose();
    expect(m.audioClose).toHaveBeenCalledTimes(1);
  });

  it('Call again is a new tap: a fresh context replaces the old one', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    m.startCall.mock.calls[0][0].onRetry();
    await flush();
    expect(m.audioCtor).toHaveBeenCalledTimes(2);
    expect(m.audioClose).toHaveBeenCalledTimes(1);
    expect(m.startCall.mock.calls[1][0].audioContext).toBe(m.ctxs[1]);
  });

  it('falls back to a default-rate context when the 16 kHz option is refused', async () => {
    m.audioCtor.mockImplementation(function (this: any, opts?: unknown) {
      if (opts) throw new Error('bad rate');
      this.resume = m.resume;
      this.close = m.audioClose;
      m.ctxs.push(this);
    });
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    await flush();
    expect(m.startCall.mock.calls[0][0].audioContext).toBe(m.ctxs[0]);
  });
});

describe('races and page hide', () => {
  it('tap, close, module resolves later: startCall is never called', async () => {
    let resolveMod!: (v: unknown) => void;
    m.loadVoiceModule.mockReturnValue(new Promise((r) => (resolveMod = r)));
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    (window as any).openChat();
    (window as any).closeChat();
    resolveMod({ startCall: m.startCall });
    await flush();
    expect(m.startCall).not.toHaveBeenCalled();
    expect(m.audioClose).toHaveBeenCalledTimes(1);
    expect(m.capture).toHaveBeenCalledWith('voice_call_failed', expect.objectContaining({ reason: 'cancelled' }));
  });

  it('double tap while loading: one init fetch, one module load, one startCall', async () => {
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    callBtn()!.click();
    await flush();
    expect(m.fetchVoiceInit).toHaveBeenCalledTimes(1);
    expect(m.loadVoiceModule).toHaveBeenCalledTimes(1);
    expect(m.startCall).toHaveBeenCalledTimes(1);
    expect(m.audioCtor).toHaveBeenCalledTimes(1);
  });

  it('destroy() before the module arrives: no startCall, context closed', async () => {
    let resolveMod!: (v: unknown) => void;
    m.loadVoiceModule.mockReturnValue(new Promise((r) => (resolveMod = r)));
    await boot({ voiceInit: PAGE_INIT });
    callBtn()!.click();
    (window as any).MemoxChatWidget.destroy();
    resolveMod({ startCall: m.startCall });
    await flush();
    expect(m.startCall).not.toHaveBeenCalled();
    expect(m.audioClose).toHaveBeenCalledTimes(1);
  });

  it('pagehide ends an active call when the gate passed; destroy() removes the listener', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    await boot({ voiceInit: PAGE_INIT });
    expect(add.mock.calls.filter((c) => c[0] === 'pagehide')).toHaveLength(1);
    callBtn()!.click();
    await flush();
    window.dispatchEvent(new Event('pagehide'));
    expect(m.handleEnd).toHaveBeenCalledTimes(1);
    (window as any).MemoxChatWidget.destroy();
    expect(remove.mock.calls.filter((c) => c[0] === 'pagehide')).toHaveLength(1);
    add.mockRestore();
    remove.mockRestore();
  });

  it('flag off: no pagehide listener is added', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    await boot();
    expect(add.mock.calls.filter((c) => c[0] === 'pagehide')).toHaveLength(0);
    add.mockRestore();
  });
});

describe('lead capture comes before a call', () => {
  async function bootWithLeadCapture() {
    vi.resetModules();
    (window as any).__simpleChatEmbedLeadCaptured = false;
    m.fetchInitConfig.mockResolvedValue({ title: 'Acme', voiceInit: PAGE_INIT });
    (window as any).MemoxChatConfig = { embedId: 'emb_test', apiBase: 'https://hub.test', leadCapture: true };
    await import('./index');
    await flush();
    root = document.getElementById('memox-chat-embed-host')!.shadowRoot!;
  }

  it('lead capture on and no details given: the call button is hidden and a click on it starts nothing', async () => {
    await bootWithLeadCapture();
    const btn = callBtn()!;
    expect(btn.style.display).toBe('none');
    btn.click();
    await flush();
    expect(m.fetchVoiceInit).not.toHaveBeenCalled();
    expect(m.loadVoiceModule).not.toHaveBeenCalled();
    expect(m.startCall).not.toHaveBeenCalled();
    expect(root.querySelector('.mcx-widget')!.classList.contains('mcx-widget--calling')).toBe(false);
  });

  it('lead capture on and the visitor gave their details on an earlier visit: the button shows and a call starts', async () => {
    localStorage.setItem(
      'simple-chat-session',
      JSON.stringify({ chatID: 'c-1', visitorInfo: { id: 7, name: 'Sara' }, timestamp: new Date().toISOString() }),
    );
    await bootWithLeadCapture();
    const btn = callBtn()!;
    expect(btn.style.display).toBe('');
    btn.click();
    await flush();
    expect(m.startCall).toHaveBeenCalledTimes(1);
  });

  it('lead capture off: the button shows without any details', async () => {
    await boot({ voiceInit: PAGE_INIT });
    expect(callBtn()!.style.display).toBe('');
  });
});

describe('MemoxChatWidget.startCall and message-sent (MMX-1824)', () => {
  it('a live pause blocks both the host call API and direct button clicks', async () => {
    await boot({ voiceInit: PAGE_INIT });
    const room = JSON.parse(localStorage.getItem('simple-chat-session')!).chatID;
    const button = callBtn()!;
    m.chats[m.chats.length - 1].receive({ type: 'ai_paused', room_name: room });
    expect((window as any).MemoxChatWidget.startCall()).toBe(false);
    button.click();
    await flush();
    expect(m.fetchVoiceInit).not.toHaveBeenCalled();
  });

  it('a chat pause never hangs up an admitted call', async () => {
    await boot({ voiceInit: PAGE_INIT });
    const room = JSON.parse(localStorage.getItem('simple-chat-session')!).chatID;
    callBtn()!.click();
    await flush();
    expect(m.startCall).toHaveBeenCalledTimes(1);
    m.chats[m.chats.length - 1].receive({ type: 'ai_paused', room_name: room });
    expect(m.handleEnd).not.toHaveBeenCalled();
  });

  it('startCall returns false without voice', async () => {
    await boot();
    expect((window as any).MemoxChatWidget.startCall()).toBe(false);
    expect(m.startCall).not.toHaveBeenCalled();
  });

  it('startCall starts the same flow as the call button', async () => {
    await boot({ voiceInit: PAGE_INIT });
    expect((window as any).MemoxChatWidget.startCall()).toBe(true);
    await flush();
    expect(m.startCall).toHaveBeenCalledTimes(1);
  });

  it('startCall returns false while the lead form is owed, and after destroy', async () => {
    (window as any).__simpleChatEmbedLeadCaptured = false;
    vi.resetModules();
    m.fetchInitConfig.mockResolvedValue({ title: 'Acme', voiceInit: PAGE_INIT });
    (window as any).MemoxChatConfig = { embedId: 'emb_test', apiBase: 'https://hub.test', leadCapture: true };
    await import('./index');
    await flush();
    const w = (window as any).MemoxChatWidget;
    expect(w.startCall()).toBe(false);
    await flush();
    expect(m.startCall).not.toHaveBeenCalled();

    await boot({ voiceInit: PAGE_INIT });
    const w2 = (window as any).MemoxChatWidget;
    w2.destroy();
    expect(w2.startCall()).toBe(false);
  });

  it('startCall opens a closed floating panel before the call starts', async () => {
    await boot({ voiceInit: PAGE_INIT });
    const widget = root.querySelector<HTMLElement>('.mcx-widget')!;
    expect(widget.classList.contains('mcx-widget--open')).toBe(false);
    expect((window as any).MemoxChatWidget.startCall()).toBe(true);
    await flush();
    expect(widget.classList.contains('mcx-widget--open')).toBe(true);
    expect(m.startCall).toHaveBeenCalledTimes(1);
  });

  it('startCall returns false while a call is already starting or live', async () => {
    await boot({ voiceInit: PAGE_INIT });
    const w = (window as any).MemoxChatWidget;
    expect(w.startCall()).toBe(true);
    expect(w.startCall()).toBe(false);
    await flush();
    expect(w.startCall()).toBe(false);
    expect(m.startCall).toHaveBeenCalledTimes(1);
  });

  it('message-sent fires once, for the first visitor message only', async () => {
    const fired = vi.fn();
    window.addEventListener('memox-chat:message-sent', fired);
    await boot();
    const input = root.querySelector<HTMLTextAreaElement | HTMLInputElement>('textarea, input[type="text"]')!;
    const send = (t: string) => {
      input.value = t;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    };
    send('   ');
    expect(fired).not.toHaveBeenCalled();
    send('hello');
    expect(fired).toHaveBeenCalledTimes(1);
    send('again');
    expect(fired).toHaveBeenCalledTimes(1);
    window.removeEventListener('memox-chat:message-sent', fired);
  });
});

describe('chat booking relay', () => {
  const request = { type: 'show_booking', request_id: 'a', name: 'Demo', email: 'a@example.test', booking_token: 'secret' };
  const status = { type: 'booking_status', request_id: 'a', status: 'loaded' };
  const reply = (detail: unknown) => window.dispatchEvent(new CustomEvent('memox-chat:booking-status', { detail }));

  it('isolates two widgets, strips unrelated fields and detaches on destroy', async () => {
    await boot({ getRileyTicket: async () => '' });
    const first = window.MemoxChatWidget!;
    await boot({ getRileyTicket: async () => '' });
    const [a, b] = m.chats;
    const shown = vi.fn();
    window.addEventListener('memox-chat:show-booking', shown, { once: true });
    a.receive({ ...request, extra: 'ignored' });
    b.receive({ ...request, request_id: 'b' });
    reply({ ...status, booking_token: 'ignored', text: 'ignored' });
    first.destroy();
    reply({ ...status, status: 'failed' });
    expect(shown.mock.calls[0]?.[0].detail).toEqual(request);
    expect(a.send.mock.calls).toEqual([[status]]);
    expect(b.send).not.toHaveBeenCalled();
    expect(JSON.stringify(localStorage)).not.toContain('secret');
    expect(JSON.stringify(m.capture.mock.calls)).not.toContain('secret');
  });

  it('keeps booking data off pages without opt-in', async () => {
    await boot();
    const shown = vi.fn();
    window.addEventListener('memox-chat:show-booking', shown);
    m.chats[0].receive(request);
    window.removeEventListener('memox-chat:show-booking', shown);
    expect(shown).not.toHaveBeenCalled();
  });

  it('does not synthesize a status when the host ignores the request', async () => {
    await boot();
    m.chats[0].receive(request);
    expect(m.chats[0].send).not.toHaveBeenCalled();
  });
});

it('replaces the cold welcome only on hub verification, keeping a single bubble', async () => {
  await boot({ getRileyTicket: async () => 'proof' });
  expect(messages().textContent).toContain('Cold welcome');
  m.chats[0].receive({ type: 'riley_welcome', text: 'Welcome back from the hub' });
  m.chats[0].receive({ type: 'riley_welcome', text: 'Welcome back from the hub' });
  expect(messages().textContent).not.toContain('Cold welcome');
  expect(messages().textContent?.match(/Welcome back/g)).toHaveLength(1);
  expect(messages().textContent).toContain('Welcome back from the hub');
});
