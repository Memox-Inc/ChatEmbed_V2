import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchVoiceInit } from './connection/init';

// Browser transports stay in the test process. The widget's bootstrap,
// analytics, event dispatch and chat-open handling run normally.
vi.mock('./connection/embed-config-listener', () => ({
  startEmbedConfigListener: vi.fn(() => ({ stop: vi.fn() })),
}));
vi.mock('./connection/api-client', () => ({
  validateSession: vi.fn(async () => 'valid'),
  createVisitor: vi.fn(async () => ({ id: 1, name: null })),
}));
const embedId = 'fixture';
const apiBase = 'https://hub.test';
const pagePath = '/try/private-fixture?token=private-query';
const pageTitle = 'Private fixture dealership';
const referrer = 'https://example.test/private-source';

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  history.replaceState(null, '', pagePath);
  document.title = pageTitle;
  vi.spyOn(document, 'referrer', 'get').mockReturnValue(referrer);
});

afterEach(() => {
  window.MemoxChatWidget?.destroy();
  delete window.MemoxChatConfig;
  history.replaceState(null, '', '/');
  document.title = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([true, false])('applies the host privacy option to chat and voice (private=%s)', async (privatePreview) => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({
    token: 'test', socket_url: 'wss://hub.test', org_id: 1,
    config: {
      memoxPosthogApiKey: 'phc_fixture', memoxPosthogHost: 'https://analytics.test',
      privatePreview: !privatePreview, // Hub configuration cannot override the host.
    },
    voice: { voice_ws_url: 'wss://voice.test/session', widget: true, recorded: false, max_call_seconds: 60 },
  }));
  vi.stubGlobal('fetch', fetchMock);
  const sockets: string[] = [];
  vi.stubGlobal('WebSocket', class {
    constructor(url: string) { sockets.push(url); }
    close() {}
  });
  window.MemoxChatConfig = { embedId, apiBase, leadCapture: false, ...(privatePreview && { privatePreview }) };
  await import('./index');
  await vi.advanceTimersByTimeAsync(0);
  expect(document.getElementById('memox-chat-embed-host')).toBeTruthy();
  window.openChat!();
  await vi.advanceTimersByTimeAsync(100);
  const voice = await fetchVoiceInit(embedId, apiBase, privatePreview);
  expect(voice?.wsUrl).toBe('wss://voice.test/session');

  const inits = fetchMock.mock.calls.filter(([url]) => url.endsWith('/embed/init/'));
  expect(inits).toHaveLength(2);
  for (const [, options] of inits) {
    const body = JSON.parse(String(options?.body));
    if (privatePreview) {
      expect(body).toEqual({ embed_id: embedId, page_url: location.origin, page_title: '', disable_experiments: true });
      expect(options?.referrerPolicy).toBe('no-referrer');
    } else {
      expect(body).toMatchObject({ embed_id: embedId, page_url: location.href, page_title: pageTitle, distinct_id: expect.any(String) });
    }
  }
  const urls = fetchMock.mock.calls.map(([url]) => url);
  expect(urls.some((url) => url.includes('/capture/'))).toBe(!privatePreview);
  expect(urls.some((url) => url.includes('/embed/events/'))).toBe(!privatePreview);
  const chatSocket = sockets.find((url) => url.includes('/ws/app/'));
  expect(chatSocket).toBeDefined();
  const metadata = JSON.parse(new URL(chatSocket!).searchParams.get('browser_metadata')!);
  expect(metadata.url).toBe(privatePreview ? location.origin : location.href);
  expect(metadata.referrer).toBe(privatePreview ? 'direct' : referrer);
});
