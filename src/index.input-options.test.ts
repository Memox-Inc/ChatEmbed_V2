/**
 * A page can set the input's placeholder and ask for focus on boot (MMX-1839, the /try page of memox.io).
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

describe('input options: inputPlaceholder and autoFocusInput (MMX-1839)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    delete (window as unknown as { MemoxChatConfig?: unknown }).MemoxChatConfig;
    vi.resetModules();
  });

  // Only the focus spy is restored: restoreAllMocks would also wipe the module mocks above.
  let focusSpy: { mockRestore(): void } | undefined;
  const spyFocus = () => (focusSpy = vi.spyOn(HTMLTextAreaElement.prototype, 'focus'));

  afterEach(() => {
    vi.clearAllMocks();
    focusSpy?.mockRestore();
    focusSpy = undefined;
  });

  async function boot(extra: Record<string, unknown>): Promise<ShadowRoot> {
    const target = document.createElement('section');
    target.id = 'chat-target';
    document.body.appendChild(target);
    window.MemoxChatConfig = {
      embedId: 'emb_input_test',
      mode: 'inline',
      parentSelector: '#chat-target',
      leadCapture: false,
      ...extra,
    } as unknown as typeof window.MemoxChatConfig;
    await import('./index');
    await Promise.resolve();
    await Promise.resolve();
    const host = document.querySelector('#memox-chat-embed-host') as HTMLElement;
    return host.shadowRoot as ShadowRoot;
  }

  it('uses the page\'s placeholder and focuses the input without scrolling the page', async () => {
    const focus = spyFocus();
    const root = await boot({ inputPlaceholder: 'Start chatting with your assistant...', autoFocusInput: true });
    const textarea = root.querySelector('textarea.mcx-textarea') as HTMLTextAreaElement;
    expect(textarea.placeholder).toBe('Start chatting with your assistant...');
    expect(root.activeElement).toBe(textarea);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('keeps the default placeholder and does not take focus when the options are absent', async () => {
    const root = await boot({});
    const textarea = root.querySelector('textarea.mcx-textarea') as HTMLTextAreaElement;
    expect(textarea.placeholder).toBe('Type your message...');
    expect(root.activeElement).toBeNull();
  });

  it('ignores a blank placeholder', async () => {
    const root = await boot({ inputPlaceholder: '   ' });
    const textarea = root.querySelector('textarea.mcx-textarea') as HTMLTextAreaElement;
    expect(textarea.placeholder).toBe('Type your message...');
  });

  it('falls back to the default placeholder when a snippet passes a non-string', async () => {
    const root = await boot({ inputPlaceholder: 123 });
    const textarea = root.querySelector('textarea.mcx-textarea') as HTMLTextAreaElement;
    expect(textarea.placeholder).toBe('Type your message...');
  });

  it('does not take focus from a field the visitor is already in', async () => {
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    const focus = spyFocus();
    await boot({ autoFocusInput: true });
    expect(document.activeElement).toBe(field);
    expect(focus).not.toHaveBeenCalled();
  });

  it('never focuses in floating mode, even when asked', async () => {
    const focus = spyFocus();
    await boot({ mode: 'floating', autoFocusInput: true });
    expect(focus).not.toHaveBeenCalled();
  });
});
