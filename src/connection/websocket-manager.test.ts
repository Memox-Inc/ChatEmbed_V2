import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEmbedConfig, VisitorInfo } from '../config/types';
import { WebSocketManager } from './websocket-manager';

// MMX-239 — `visitor_info` was JSON.stringify'd straight into the query string
// while `browser_metadata`, immediately beside it, was wrapped in
// encodeURIComponent. Two consequences: an "&" in a visitor's name split the
// query string, and a literal "%" was mangled before the server ever saw it.
//
// The hub already decodes this param with urllib.parse.unquote
// (chat_app/services/app_websocket_service.py), so encoding it on the client is
// the symmetric half of the fix — no backend change is involved.

const CONFIG = {
  socketUrl: 'wss://hub.memox.io',
  org_id: 7,
} as unknown as ChatEmbedConfig;

function connectWith(visitorInfo: VisitorInfo) {
  const urls: string[] = [];

  class CapturingWebSocket {
    constructor(url: string) {
      urls.push(url);
    }
    close() {}
    send() {}
    addEventListener() {}
  }

  vi.stubGlobal('WebSocket', CapturingWebSocket as unknown as typeof WebSocket);

  const manager = new WebSocketManager(CONFIG, () => {});
  manager.connect(visitorInfo, 'chat-1');

  return urls;
}

/**
 * Read the param back the way the server does: split the query string, decode
 * once with unquote(), then parse. `URLSearchParams.get` performs exactly that
 * single decode, so it must not be decoded again here.
 */
function readVisitorInfo(url: string): unknown {
  return JSON.parse(new URL(url).searchParams.get('visitor_info') ?? '');
}

describe('WebSocketManager — visitor_info is percent-encoded (MMX-239)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('encodes an ampersand so it cannot split the query string', () => {
    const urls = connectWith({ id: 1, name: 'Tom & Jerry' });

    expect(readVisitorInfo(urls[0])).toEqual({ id: 1, name: 'Tom & Jerry' });
  });

  it('encodes a percent sign so it survives the round trip intact', () => {
    const urls = connectWith({ id: 1, name: '50%20off' });

    expect(readVisitorInfo(urls[0])).toEqual({ id: 1, name: '50%20off' });
  });

  it('still sends a plain visitor through unchanged', () => {
    const urls = connectWith({ id: 1, name: 'Jane Doe' });

    expect(readVisitorInfo(urls[0])).toEqual({ id: 1, name: 'Jane Doe' });
  });
});

describe('Riley chat ticket', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function open(getRileyTicket: () => Promise<string | null>) {
    const send = vi.fn();
    class Socket {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 1;
      send = send;
      onopen?: () => Promise<void>;
      close() {}
      constructor(public url: string) { socket = this; }
    }
    let socket!: Socket;
    vi.stubGlobal('WebSocket', Socket);
    const manager = new WebSocketManager({ ...CONFIG, getRileyTicket }, vi.fn());
    manager.connect({ id: 1, name: 'Demo' }, 'chat-1');
    const opened = socket.onopen!();
    return { manager, socket, send, opened };
  }

  it('sends proof before accepting messages, never in a URL', async () => {
    const { manager, socket, send, opened } = open(async () => 'private-ticket');
    expect(manager.readyState).toBe(WebSocket.CONNECTING);
    manager.send({ message: 'early' });
    expect(send).not.toHaveBeenCalled();
    await opened;
    expect(socket.url).not.toContain('private-ticket');
    expect(send.mock.calls.map(([s]) => JSON.parse(s))).toEqual([{ type: 'riley_start', riley_ticket: 'private-ticket' }]);
    expect(manager.connected).toBe(true);
    manager.close();
  });

  it('falls back after two seconds when the host stalls', async () => {
    vi.useFakeTimers();
    const cold = open(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(2000);
    await cold.opened;
    expect(cold.manager.connected).toBe(true);
    expect(cold.send).not.toHaveBeenCalled();
    cold.manager.close();
  });

  it('uses cold chat on failure and ignores delayed tickets after teardown', async () => {
    const cold = open(async () => { throw Error(); });
    await cold.opened;
    expect(cold.manager.connected).toBe(true);
    expect(cold.send).not.toHaveBeenCalled();
    cold.manager.close();
    const stale = open(async () => 'stale');
    stale.manager.close();
    await stale.opened;
    expect(stale.send).not.toHaveBeenCalled();
    expect(stale.manager.connected).toBe(false);
  });
});
