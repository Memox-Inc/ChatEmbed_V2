// Chat-bundle side of the voice call: the tap handler, a tiny loading shell,
// and the hand-off to the on-demand voice bundle. It imports nothing from the
// voice bundle except the loader, the init fetch and types. The few strings
// below are duplicated on purpose so the chat bundle never pulls in copy.ts.
import type { CallHandle, VoiceEventName, VoiceModule } from '../voice/types';
import { loadVoiceModule } from '../voice/loader';
import { fetchVoiceInit } from '../connection/init';

export const CALL_TEXT = {
  calling: 'Calling…',
  failHead: "Couldn't start the call",
  failLine: 'Please try again.',
  back: 'Back to chat',
  retry: 'Try again',
  aria: (businessName: string): string => `Call ${businessName}`,
};

/** A 4404 (token) failure this quick after starting is retried once with a fresh init. */
const SILENT_RETRY_WITHIN_MS = 2000;

export interface CallLauncherOptions {
  embedId: string;
  apiBase: string;
  businessName: string;
  /** The chat script's own URL (see index.ts); null if it could not be found. */
  scriptSrc: string | null;
  callBtn: HTMLElement;
  /** Where the call screen goes (inserted before this node, inside its parent). */
  anchor: HTMLElement;
  /** Chat surfaces hidden (not removed) while a call is on screen. */
  hideWhileCalling(): Array<HTMLElement | null | undefined>;
  postEvent(name: VoiceEventName, props: Record<string, unknown>): void;
}

export interface CallLauncher {
  /** The call button's click handler. */
  onTap(): void;
  /** End any call and restore the chat (panel closed, widget destroyed). */
  end(): void;
}

function unlockAudio(): AudioContext | null {
  try {
    const C: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!C) return null;
    const ctx = new C();
    void ctx.resume?.();
    return ctx;
  } catch {
    return null;
  }
}

export function createCallLauncher(o: CallLauncherOptions): CallLauncher {
  let active = false;
  let seq = 0;
  let host: HTMLDivElement | null = null;
  let handle: CallHandle | null = null;
  let unlock: AudioContext | null = null;
  let hidden: Array<[HTMLElement, string]> = [];
  let startedAt = 0;

  function releaseUnlock(): void {
    const c = unlock;
    unlock = null;
    try {
      void c?.close?.();
    } catch {
      /* noop */
    }
  }

  function shell(headline: string, line?: string): HTMLElement {
    const box = document.createElement('div');
    box.setAttribute('role', 'status');
    box.style.cssText =
      'flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;padding:16px;color:var(--t1)';
    const h = document.createElement('h2');
    h.textContent = headline;
    h.tabIndex = -1;
    h.style.cssText = 'margin:0;font-size:20px;font-weight:700;outline:none';
    box.appendChild(h);
    if (line) {
      const p = document.createElement('p');
      p.textContent = line;
      p.style.cssText = 'margin:0;font-size:14px;color:var(--t2)';
      box.appendChild(p);
    }
    return box;
  }

  function setShell(el: HTMLElement): void {
    host?.replaceChildren(el);
    el.querySelector('h2')?.focus();
  }

  function mount(): void {
    if (host) return;
    host = document.createElement('div');
    host.className = 'mcx-call-host';
    host.style.cssText = 'flex:1;min-height:0;display:flex;flex-direction:column';
    o.anchor.parentElement?.insertBefore(host, o.anchor);
    hidden = [];
    for (const el of o.hideWhileCalling()) {
      if (!el) continue;
      hidden.push([el, el.style.display]);
      el.style.display = 'none';
    }
  }

  function close(restoreFocus: boolean): void {
    if (!active) return;
    active = false;
    seq++;
    const h = handle;
    handle = null;
    try {
      h?.end();
    } catch {
      /* noop */
    }
    host?.remove();
    host = null;
    for (const [el, display] of hidden) el.style.display = display;
    hidden = [];
    releaseUnlock();
    if (restoreFocus) o.callBtn.focus();
  }

  function fail(): void {
    releaseUnlock();
    o.postEvent('voice_call_failed', { reason: 'load-failed', ms: Date.now() - startedAt });
    const box = shell(CALL_TEXT.failHead, CALL_TEXT.failLine);
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;margin-top:8px';
    for (const [label, fn] of [
      [CALL_TEXT.back, () => close(true)],
      [CALL_TEXT.retry, () => begin()],
    ] as Array<[string, () => void]>) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText =
        'padding:10px 16px;border-radius:999px;border:1px solid var(--bl);background:var(--bg);color:var(--t1);font:inherit;font-size:14px;font-weight:600;cursor:pointer';
      b.addEventListener('click', fn);
      row.appendChild(b);
    }
    box.appendChild(row);
    setShell(box);
  }

  async function run(id: number, attempt: number): Promise<void> {
    // Both start inside the tap's task; init is ALWAYS fresh (a call token is single-use).
    const initP = fetchVoiceInit(o.embedId, o.apiBase);
    const modP: Promise<VoiceModule> = o.scriptSrc
      ? loadVoiceModule(o.scriptSrc)
      : Promise.reject(new Error('chat script url unknown'));
    let init: Awaited<typeof initP>;
    let mod: VoiceModule;
    try {
      [init, mod] = await Promise.all([initP, modP]);
    } catch {
      if (id === seq) fail();
      return;
    }
    if (id !== seq) return;
    if (!init || !init.widget) return fail();
    host?.replaceChildren();
    try {
      handle = mod.startCall({
        container: host as HTMLElement,
        init,
        businessName: o.businessName,
        onClose: () => close(true),
        onRetry: () => {
          handle = null;
          begin();
        },
        onEvent: (name, props) => {
          if (
            name === 'voice_call_failed' &&
            props.reason === 'unavailable' &&
            attempt === 1 &&
            typeof props.ms === 'number' &&
            props.ms < SILENT_RETRY_WITHIN_MS
          ) {
            // Swallow and retry once, before the browser paints the error.
            queueMicrotask(() => {
              if (id !== seq) return;
              const h = handle;
              handle = null;
              h?.end();
              const next = ++seq;
              setShell(shell(CALL_TEXT.calling));
              void run(next, 2);
            });
            return;
          }
          o.postEvent(name, props);
        },
      });
    } catch {
      return fail();
    }
    releaseUnlock();
  }

  /** Starts (or restarts) a call. Everything before the first await is synchronous in the tap. */
  function begin(): void {
    const id = ++seq;
    active = true;
    startedAt = Date.now();
    releaseUnlock();
    unlock = unlockAudio(); // keeps the tap's audio permission alive across the awaits below
    mount();
    setShell(shell(CALL_TEXT.calling));
    void run(id, 1);
  }

  return {
    onTap() {
      if (active) return;
      begin();
    },
    end() {
      close(false);
    },
  };
}
