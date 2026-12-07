import type { VoiceModule } from './types';

const LOAD_TIMEOUT_MS = 10_000;
let pending: Promise<VoiceModule> | null = null;

/** Same folder as the chat script, file name chat-embed-voice.js, query/hash kept. */
export function voiceScriptUrl(chatScriptSrc: string): string {
  return chatScriptSrc.replace(/[^/?#]*(?=[?#]|$)/, 'chat-embed-voice.js');
}

/** Load the voice bundle once. The promise is cached; a rejection clears the cache so a retry works. */
export function loadVoiceModule(chatScriptSrc: string): Promise<VoiceModule> {
  if (pending) return pending;
  const p = new Promise<VoiceModule>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = (msg: string) => {
      clearTimeout(timer);
      script.remove();
      reject(new Error(msg));
    };
    const timer = setTimeout(() => fail('voice module load timed out'), LOAD_TIMEOUT_MS);
    script.async = true;
    script.src = voiceScriptUrl(chatScriptSrc);
    script.addEventListener('load', () => {
      const mod = (window as unknown as { MemoxChatEmbedVoice?: VoiceModule }).MemoxChatEmbedVoice;
      if (!mod) return fail('voice module missing after load');
      clearTimeout(timer);
      resolve(mod);
    });
    script.addEventListener('error', () => fail('voice module failed to load'));
    document.head.appendChild(script);
  });
  pending = p;
  p.catch(() => {
    if (pending === p) pending = null;
  });
  return p;
}
