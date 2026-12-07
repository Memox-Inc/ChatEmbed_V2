import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CDN = 'https://cdn.jsdelivr.net/gh/Memox-Inc/ChatEmbed_V2@v3/dist/chat-embed.js';

describe('voiceScriptUrl', () => {
  it('swaps the file name in the same folder', async () => {
    const { voiceScriptUrl } = await import('./loader');
    expect(voiceScriptUrl(CDN)).toBe(
      'https://cdn.jsdelivr.net/gh/Memox-Inc/ChatEmbed_V2@v3/dist/chat-embed-voice.js',
    );
  });
  it('keeps a pinned version', async () => {
    const { voiceScriptUrl } = await import('./loader');
    expect(voiceScriptUrl(CDN.replace('@v3/', '@v3.2.4/'))).toContain('ChatEmbed_V2@v3.2.4/dist/chat-embed-voice.js');
  });
  it('keeps the query string', async () => {
    const { voiceScriptUrl } = await import('./loader');
    expect(voiceScriptUrl(`${CDN}?v=9`)).toBe(
      'https://cdn.jsdelivr.net/gh/Memox-Inc/ChatEmbed_V2@v3/dist/chat-embed-voice.js?v=9',
    );
  });
  it('works for self-hosted files', async () => {
    const { voiceScriptUrl } = await import('./loader');
    expect(voiceScriptUrl('https://x.test/assets/chat-embed.js')).toBe('https://x.test/assets/chat-embed-voice.js');
  });
});

describe('loadVoiceModule', () => {
  beforeEach(() => {
    vi.resetModules();
    document.head.innerHTML = '';
    delete (window as any).MemoxChatEmbedVoice;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('adds one script for two calls and resolves with the global on load', async () => {
    const { loadVoiceModule } = await import('./loader');
    const a = loadVoiceModule(CDN);
    const b = loadVoiceModule(CDN);
    const scripts = document.querySelectorAll('script');
    expect(scripts.length).toBe(1);
    expect(scripts[0].src).toContain('chat-embed-voice.js');
    const mod = { startCall: vi.fn() };
    (window as any).MemoxChatEmbedVoice = mod;
    scripts[0].dispatchEvent(new Event('load'));
    await expect(a).resolves.toBe(mod);
    await expect(b).resolves.toBe(mod);
  });

  it('rejects on error and allows a retry', async () => {
    const { loadVoiceModule } = await import('./loader');
    const a = loadVoiceModule(CDN);
    document.querySelector('script')!.dispatchEvent(new Event('error'));
    await expect(a).rejects.toBeInstanceOf(Error);
    const c = loadVoiceModule(CDN);
    c.catch(() => {});
    expect(document.querySelectorAll('script').length).toBe(1);
    const mod = { startCall: vi.fn() };
    (window as any).MemoxChatEmbedVoice = mod;
    document.querySelector('script')!.dispatchEvent(new Event('load'));
    await expect(c).resolves.toBe(mod);
  });

  it('rejects after 10 seconds', async () => {
    vi.useFakeTimers();
    const { loadVoiceModule } = await import('./loader');
    const a = loadVoiceModule(CDN);
    const assertion = expect(a).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });

  it('rejects when the script loads but the global is missing', async () => {
    const { loadVoiceModule } = await import('./loader');
    const a = loadVoiceModule(CDN);
    document.querySelector('script')!.dispatchEvent(new Event('load'));
    await expect(a).rejects.toThrow();
  });
});
