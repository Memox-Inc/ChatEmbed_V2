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
  WebSocketManager: vi.fn().mockImplementation((_config: unknown, onMessage: (data: Frame) => void) => {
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
      close: vi.fn(),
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

async function boot(): Promise<ShadowRoot> {
  window.MemoxChatConfig = {
    embedId: 'emb_handover_takeover_test',
    leadCapture: true,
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
