/**
 * MMX-1893: a rep who replies without opening the chat claims it by replying, and the
 * handover_message frame can arrive much later. The widget must treat the rep's message as
 * the start of the handover, and must not leave a pending bot typing bubble (which locked
 * the visitor's input for good).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

type Frame = Record<string, unknown>;
let capturedOnMessage: ((data: Frame) => void) | null = null;
const wsSend = vi.fn();
vi.mock('./connection/websocket-manager', () => ({
  WebSocketManager: vi.fn().mockImplementation(function (_config: unknown, onMessage: (data: Frame) => void) {
    capturedOnMessage = onMessage;
    // connectWebSocket() returns early while connected is true, and that early return skips the
    // code that restores chatID from the stored session. Start disconnected; connect() flips it.
    const ws = {
      connected: false,
      readyState: 1, // OPEN
      connect: vi.fn(() => {
        ws.connected = true;
      }),
      send: wsSend,
      close: vi.fn(() => { ws.connected = false; }),
    };
    return ws;
  }),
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

const ROOM = 'room-MMX-1893-test';
const JOINED = 'Dana has joined the conversation';

interface Stored {
  text: string;
  sender: string;
  notificationType?: string;
}

const stored = (): Stored[] => JSON.parse(localStorage.getItem('simple-chat-messages') || '[]');
const joinedCount = (): number => stored().filter((m) => m.text === JOINED).length;
const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

async function boot(leadCapture = true): Promise<ShadowRoot> {
  window.MemoxChatConfig = {
    embedId: 'emb_handover_takeover_test',
    leadCapture,
  } as unknown as typeof window.MemoxChatConfig;
  await import('./index');
  await flush();
  expect(capturedOnMessage, 'WS onMessage should be captured').toBeTruthy();
  const host = document.querySelector('#memox-chat-embed-host') as HTMLElement;
  return host.shadowRoot as ShadowRoot;
}

function visitorSends(root: ShadowRoot, text: string): void {
  const textarea = root.querySelector('textarea.mcx-textarea') as HTMLTextAreaElement;
  const sendBtn = root.querySelector('.mcx-send-btn') as HTMLButtonElement;
  textarea.value = text;
  textarea.dispatchEvent(new Event('input')); // enables the send button
  sendBtn.click();
}

const repFrame = (content: string): Frame => ({
  room_name: ROOM,
  sender_type: 'sales_rep',
  sender: 'Dana',
  content,
});
const handoverFrame = (): Frame => ({
  room_name: ROOM,
  message_type: 'handover_message',
  assigned_user_name: 'Dana',
});
const botFrame = (content: string): Frame => ({
  room_name: ROOM,
  sender_type: 'ai',
  content,
});

describe('a rep reply starts the handover (MMX-1893)', () => {
  beforeEach(() => {
    vi.resetModules();
    capturedOnMessage = null;
    wsSend.mockClear();
    localStorage.setItem(
      'simple-chat-session',
      JSON.stringify({
        chatID: ROOM,
        timestamp: new Date().toISOString(),
        visitorInfo: { id: 'v_test', name: 'Test' },
      }),
    );
    localStorage.setItem(
      'simple-chat-messages',
      JSON.stringify([{ text: 'Hi', sender: 'ai', isWelcomeMessage: false, created_at: '12:00' }]),
    );
  });

  afterEach(() => {
    document.querySelectorAll('#memox-chat-embed-host').forEach((el) => el.remove());
    localStorage.clear();
  });

  it('paints the complete reply when completion beats the animation frame (MMX-1905)', async () => {
    const root = await boot(false);
    visitorSends(root, 'Can you help?');
    capturedOnMessage!(botFrame('Yep,'));
    capturedOnMessage!(botFrame(' we answer **after hours**.'));
    capturedOnMessage!({ ...botFrame(''), is_complete: true });

    expect(stored().slice(-1)[0]?.text).toBe('Yep, we answer **after hours**.');
    const bubbles = root.querySelectorAll('.mcx-bubble--bot');
    expect(bubbles[bubbles.length - 1].textContent).toContain('Yep, we answer after hours.');
    expect(bubbles[bubbles.length - 1].querySelector('strong')?.textContent).toBe('after hours');
    expect(root.querySelector('textarea')!.disabled).toBe(false);
  });

  it('a pause unlocks only its room, preserves the message and allows human replies', async () => {
    const root = await boot();
    visitorSends(root, 'Still there?');
    const pause = { type: 'ai_paused', reason: 'cap', room_name: ROOM };
    capturedOnMessage!({ ...pause, room_name: 'other' });
    capturedOnMessage!({ type: 'ai_paused', reason: 'cap' });
    expect(root.querySelector('textarea')!.disabled).toBe(true);
    capturedOnMessage!(pause);
    capturedOnMessage!(pause);
    expect(root.querySelector('textarea')!.disabled).toBe(false);
    expect(stored().slice(-1)[0]?.text).toBe('Still there?');
    expect(root.querySelectorAll('.mcx-handoff-status')).toHaveLength(1);
    expect(root.textContent).toContain('Our team will reply shortly');
    visitorSends(root, 'Follow up');
    expect(root.querySelector('textarea')!.disabled).toBe(false);
    capturedOnMessage!(repFrame('Happy to help'));
    expect(root.querySelector('.mcx-handoff-status')).toBeNull();
    expect(stored().slice(-1)[0]?.text).toBe('Happy to help');
  });

  it('retries anonymous visitor creation instead of restoring an offline placeholder', async () => {
    localStorage.setItem('simple-chat-session', JSON.stringify({
      chatID: ROOM, visitorInfo: { id: 'offline_123', name: 'Anonymous' },
    }));
    await boot(false);
    expect(JSON.parse(localStorage.getItem('simple-chat-session')!).visitorInfo.id).toBe('v_test');
  });

  it('does not carry a pause over to a fresh room', async () => {
    const root = await boot(false);
    capturedOnMessage!({ type: 'ai_paused', room_name: ROOM });
    expect(root.querySelector('.mcx-handoff-status')).toBeTruthy();
    Array.from(root.querySelectorAll('button')).find(btn => btn.title === 'Clear session & restart')!.click();
    await flush();
    expect(root.querySelector('.mcx-handoff-status')).toBeNull();
    expect(root.querySelector('.mcx-lead-conv')).toBeNull();
    const room = JSON.parse(localStorage.getItem('simple-chat-session')!).chatID;
    expect(room).toBeTruthy();
    expect(room).not.toBe(ROOM);
    capturedOnMessage!({ type: 'ai_paused', room_name: room });
    expect(root.querySelector('.mcx-handoff-status')).toBeTruthy();
  });

  it('keeps the submitted visitor when the site returns to anonymous mode', async () => {
    localStorage.setItem('simple-chat-leads', '[{}]');
    localStorage.setItem('simple-chat-session', JSON.stringify({
      chatID: ROOM, visitorInfo: { id: 'known', name: 'Known' }, timestamp: new Date().toISOString(),
    }));
    await boot(false);
    expect(JSON.parse(localStorage.getItem('simple-chat-session')!).visitorInfo.id).toBe('known');
  });

  it('offers a reply address in the existing chat on a live pause', async () => {
    const root = await boot(false);
    capturedOnMessage!({ type: 'ai_paused', room_name: ROOM });
    expect(root.textContent).toContain('leave your email');
    expect(root.querySelector('textarea')!.disabled).toBe(false);
  });

  it('a welcome alone does not skip paused contact capture', async () => {
    localStorage.setItem('simple-chat-messages', JSON.stringify([{ text: 'Hi', isWelcomeMessage: true }]));
    vi.mocked((await import('./connection/init')).fetchInitConfig).mockResolvedValueOnce({ aiPaused: true });
    const root = await boot(false);
    expect(root.querySelector('.mcx-lead-conv')).toBeTruthy();
  });

  it('a resumed AI reply clears the pause and restores normal typing', async () => {
    const root = await boot();
    capturedOnMessage!({ message_type: 'ai_paused', room_name: ROOM });
    capturedOnMessage!(botFrame('Welcome back'));
    expect(root.querySelector('.mcx-handoff-status')).toBeNull();
    visitorSends(root, 'Another question');
    expect(root.querySelector('textarea')!.disabled).toBe(true);
  });

  it('paused init offers a new visitor the lead form even with capture off', async () => {
    localStorage.clear();
    window.__simpleChatEmbedLeadCaptured = false;
    vi.mocked((await import('./connection/init')).fetchInitConfig).mockResolvedValueOnce({
      aiPaused: true, leadCaptureConfig: { enabled: false, fields: [], variant: 'single_step' },
    });
    const root = await boot(false);
    expect(root.querySelector('.mcx-lead-conv input[type=email]')).toBeTruthy();
    expect(root.textContent).toContain('Our team will reply shortly');
  });

  it('rep message first: one join notice before it, no typing bubble, input stays usable', async () => {
    const root = await boot();
    capturedOnMessage!(repFrame('Hi, Dana here'));

    const msgs = stored();
    const joinIdx = msgs.findIndex((m) => m.text === JOINED);
    const repIdx = msgs.findIndex((m) => m.sender === 'sales_rep');
    expect(joinIdx).toBeGreaterThan(-1);
    expect(joinIdx).toBeLessThan(repIdx);
    expect(msgs[joinIdx].notificationType).toBe('joined');
    expect(joinedCount()).toBe(1);
    expect(JSON.parse(localStorage.getItem('simple-chat-session')!).handoverOccurred).toBe(true);

    visitorSends(root, 'first reply');
    expect(stored().some((m) => m.text === '' && m.sender === 'bot')).toBe(false);
    expect(root.querySelector('.mcx-typing-dots')).toBeNull();
    expect(wsSend).toHaveBeenCalledTimes(1);

    visitorSends(root, 'second reply');
    expect(wsSend).toHaveBeenCalledTimes(2);
    expect((root.querySelector('textarea.mcx-textarea') as HTMLTextAreaElement).disabled).toBe(false);
  });

  it('a later handover_message for the same handover adds no second notice', async () => {
    await boot();
    capturedOnMessage!(repFrame('Hi, Dana here'));
    capturedOnMessage!(handoverFrame());
    expect(joinedCount()).toBe(1);
  });

  it('typing bubble pending, then handover_message: bubble gone and the visitor can send again', async () => {
    const root = await boot();
    visitorSends(root, 'hello?');
    expect(stored()[stored().length - 1].text).toBe('');
    expect(root.querySelector('.mcx-typing-dots')).not.toBeNull();
    expect(wsSend).toHaveBeenCalledTimes(1);

    capturedOnMessage!(handoverFrame());
    expect(stored().some((m) => m.text === '' && m.sender === 'bot')).toBe(false);
    expect(root.querySelector('.mcx-typing-dots')).toBeNull();
    expect(joinedCount()).toBe(1);

    expect((root.querySelector('textarea.mcx-textarea') as HTMLTextAreaElement).disabled).toBe(false);
    visitorSends(root, 'still there?');
    expect(wsSend).toHaveBeenCalledTimes(2);
  });

  it('a handover_message naming a different rep after a rep-first takeover adds that rep\'s notice', async () => {
    await boot();
    capturedOnMessage!(repFrame('Hi, Dana here'));
    capturedOnMessage!({ ...handoverFrame(), assigned_user_name: 'Sam' });
    expect(joinedCount()).toBe(1);
    expect(stored().filter((m) => m.text === 'Sam has joined the conversation')).toHaveLength(1);
  });

  it('a bot frame after the takeover is not rendered', async () => {
    await boot();
    capturedOnMessage!(repFrame('Hi, Dana here'));
    capturedOnMessage!(botFrame('Late bot answer'));
    expect(stored().some((m) => m.text === 'Late bot answer')).toBe(false);
  });

  it('typing bubble pending, then a rep message: bubble gone and the visitor can send again', async () => {
    const root = await boot();
    visitorSends(root, 'hello?');
    capturedOnMessage!(repFrame('Hi, Dana here'));
    expect(root.querySelector('.mcx-typing-dots')).toBeNull();
    expect(stored().some((m) => m.text === '')).toBe(false);
    const msgs = stored();
    const joinIdx = msgs.findIndex((m) => m.text === JOINED);
    expect(joinedCount()).toBe(1);
    expect(msgs[joinIdx + 1].sender).toBe('sales_rep');
    visitorSends(root, 'thanks');
    expect(wsSend).toHaveBeenCalledTimes(2);
  });

  it('ordinary order (handover_message, then rep messages) shows exactly one notice', async () => {
    await boot();
    capturedOnMessage!(handoverFrame());
    capturedOnMessage!(repFrame('Hi'));
    capturedOnMessage!(repFrame('Anything else?'));
    expect(joinedCount()).toBe(1);
    expect(stored().filter((m) => m.sender === 'sales_rep')).toHaveLength(2);
  });

  it('a bot reply with no handover still renders (regression guard)', async () => {
    const root = await boot();
    visitorSends(root, 'question');
    expect(root.querySelector('.mcx-typing-dots')).not.toBeNull();

    capturedOnMessage!(botFrame('Here is the answer'));
    expect(root.querySelector('.mcx-typing-dots')).toBeNull();
    expect(stored().some((m) => m.sender === 'bot' && m.text === 'Here is the answer')).toBe(true);
    expect(joinedCount()).toBe(0);
  });
});
