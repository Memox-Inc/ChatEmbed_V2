/**
 * A page can put the starter questions just above the message box (MMX-1839, the /try page of memox.io).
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
  createVisitor: vi.fn().mockResolvedValue({ id: 'v_test', name: null }),
}));

vi.mock('./connection/websocket-manager', () => ({
  WebSocketManager: vi.fn().mockImplementation(function () {
    return {
      connected: false,
      readyState: 3,
      connect: vi.fn(),
      send: vi.fn(),
      close: vi.fn(),
    };
  }),
}));

// Lead form is skipped — inline mode doesn't show one, but mock keeps boot path simple.
vi.mock('./ui/forms/lead-capture-form', () => ({
  createLeadCaptureForm: vi.fn().mockImplementation(
    (_config: unknown, onComplete: (lead: Record<string, string> | null) => void) => {
      onComplete(null);
      return document.createElement('div');
    },
  ),
}));

vi.mock('./ui/shadow-host', () => ({
  createShadowHost: () => {
    const host = document.createElement('div');
    host.id = 'memox-chat-embed-host';
    const root = host.attachShadow({ mode: 'open' });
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

describe('quickQuestionsPlacement (MMX-1839)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    delete (window as unknown as { MemoxChatConfig?: unknown }).MemoxChatConfig;
    vi.resetModules();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function boot(extra: Record<string, unknown>): Promise<ShadowRoot> {
    const target = document.createElement('section');
    target.id = 'chat-target';
    document.body.appendChild(target);
    window.MemoxChatConfig = {
      embedId: 'emb_chips_test',
      mode: 'inline',
      parentSelector: '#chat-target',
      leadCapture: false,
      welcomeMessage: 'Hi there',
      quickQuestions: ['What brands do you carry?', 'Do you offer financing?'],
      ...extra,
    } as unknown as typeof window.MemoxChatConfig;
    await import('./index');
    for (let i = 0; i < 4; i++) await Promise.resolve();
    const host = document.querySelector('#memox-chat-embed-host') as HTMLElement;
    return host.shadowRoot as ShadowRoot;
  }

  const parts = (root: ShadowRoot) => ({
    chips: root.querySelector('.mcx-quick-questions') as HTMLElement,
    messages: root.querySelector('.mcx-messages') as HTMLElement,
    input: root.querySelector('textarea.mcx-textarea')!.closest('.mcx-widget > *') as HTMLElement,
  });

  it('above-input: the chips are the row right before the message box, not in the message list', async () => {
    const root = await boot({ quickQuestionsPlacement: 'above-input' });
    const { chips, messages, input } = parts(root);
    expect(chips).toBeTruthy();
    expect(messages.contains(chips)).toBe(false);
    expect(chips.nextElementSibling).toBe(input);
    expect(chips.classList.contains('mcx-quick-questions--above-input')).toBe(true);
    expect(chips.style.display).toBe('flex');
  });

  it('default: the chips stay in the message list, as on every customer site today', async () => {
    const root = await boot({});
    const { chips, messages } = parts(root);
    expect(messages.contains(chips)).toBe(true);
    expect(chips.classList.contains('mcx-quick-questions--above-input')).toBe(false);
  });

  it('an unknown placement value keeps the default', async () => {
    const root = await boot({ quickQuestionsPlacement: 'sideways' });
    const { chips, messages } = parts(root);
    expect(messages.contains(chips)).toBe(true);
  });

  async function send(root: ShadowRoot, text: string): Promise<void> {
    const textarea = root.querySelector('textarea.mcx-textarea') as HTMLTextAreaElement;
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    for (let i = 0; i < 4; i++) await Promise.resolve();
  }

  it('above-input: after a new message renders, the chips are still the row above the box', async () => {
    const root = await boot({ quickQuestionsPlacement: 'above-input' });
    await send(root, 'Hello');
    const { chips, messages, input } = parts(root);
    expect(messages.textContent).toContain('Hello');
    expect(messages.contains(chips)).toBe(false);
    expect(chips.nextElementSibling).toBe(input);
  });

  it('above-input, not permanent: the row hides once the conversation starts, and the scroll button drops back', async () => {
    const root = await boot({ quickQuestionsPlacement: 'above-input', quickQuestionsPermanent: false });
    const widget = root.querySelector('.mcx-widget') as HTMLElement;
    const { chips } = parts(root);
    expect(chips.style.display).toBe('flex');
    expect(widget.classList.contains('mcx-widget--chips-above')).toBe(true);
    await send(root, 'Hello');
    expect(chips.style.display).toBe('none');
    expect(widget.classList.contains('mcx-widget--chips-above')).toBe(false);
  });

  it('default: the scroll button is never lifted', async () => {
    const root = await boot({});
    expect((root.querySelector('.mcx-widget') as HTMLElement).classList.contains('mcx-widget--chips-above')).toBe(false);
  });
});
