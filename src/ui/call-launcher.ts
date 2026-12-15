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
  unavailableHead: 'Calls are not available right now',
  unavailableLine: 'You can keep chatting here.',
  back: 'Back to chat',
  retry: 'Try again',
  aria: (businessName: string): string => `Call ${businessName}`,
};

/** Close code 4404 means the call token was rejected: retried once with a fresh init. */
const TOKEN_REJECTED_CODE = 4404;

export interface CallLauncherOptions {
  embedId: string;
  apiBase: string;
  getRileyTicket?: import('../connection/riley-ticket').TicketProvider;
  businessName: string;
  /** The chat script's own URL (see index.ts); null if it could not be found. */
  scriptSrc: string | null;
  callBtn: HTMLElement;
  /** The panel root. It gets `mcx-widget--calling` while a call is on screen (CSS hides the chat). */
  widget: HTMLElement;
  /** Where the call screen goes (inserted before this node, inside the widget). */
  anchor: HTMLElement;
  /** Refresh / clear-session buttons are disabled for the length of a call. */
  setBusy(busy: boolean): void;
  postEvent(name: VoiceEventName, props: Record<string, unknown>): void;
}

export interface CallLauncher {
  /** True from the tap until the call screen closes. */
  readonly active: boolean;
  /** The call button's click handler. */
  onTap(): void;
  /** End any call and restore the chat (panel closed, widget destroyed). */
  end(): void;
}

/**
 * The context the call will really use, created and resumed here, synchronously
 * inside the tap (the only place a gesture is guaranteed). 16 kHz as the
 * capture path wants; some browsers refuse the option, so fall back to default.
 */
function createCallContext(): AudioContext | null {
  const C: typeof AudioContext | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!C) return null;
  let ctx: AudioContext;
  try {
    ctx = new C({ sampleRate: 16000 });
  } catch {
    try {
      ctx = new C();
    } catch {
      return null;
    }
  }
  try {
    void ctx.resume?.()?.catch?.(() => undefined);
  } catch {
    /* judged later by the voice bundle */
  }
  return ctx;
}

export function createCallLauncher(o: CallLauncherOptions): CallLauncher {
  let active = false;
  let seq = 0;
  let host: HTMLDivElement | null = null;
  let handle: CallHandle | null = null;
  let audioCtx: AudioContext | null = null;
  let startedAt = 0;
  let settled = false; // the voice bundle (or a failure screen) now owns what the visitor sees

  function releaseAudio(): void {
    const c = audioCtx;
    audioCtx = null;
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
    o.widget.classList.add('mcx-widget--calling');
    o.setBusy(true);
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
    if (!settled && h === null) {
      o.postEvent('voice_call_failed', { reason: 'cancelled', ms: Date.now() - startedAt });
    }
    host?.remove();
    host = null;
    o.widget.classList.remove('mcx-widget--calling');
    o.setBusy(false);
    releaseAudio();
    if (restoreFocus) o.callBtn.focus();
  }

  function fail(kind: 'load-failed' | 'unavailable'): void {
    settled = true;
    releaseAudio();
    o.postEvent('voice_call_failed', { reason: kind, ms: Date.now() - startedAt });
    const unavailable = kind === 'unavailable';
    const box = shell(
      unavailable ? CALL_TEXT.unavailableHead : CALL_TEXT.failHead,
      unavailable ? CALL_TEXT.unavailableLine : CALL_TEXT.failLine,
    );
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
    // Module load starts on tap. Fresh init waits up to 2s for optional builder proof.
    const initP = fetchVoiceInit(o.embedId, o.apiBase, o.getRileyTicket);
    const modP: Promise<VoiceModule> = o.scriptSrc
      ? loadVoiceModule(o.scriptSrc)
      : Promise.reject(new Error('chat script url unknown'));
    let init: Awaited<typeof initP>;
    let mod: VoiceModule;
    try {
      [init, mod] = await Promise.all([initP, modP]);
    } catch {
      if (id === seq) fail('load-failed');
      return;
    }
    if (id !== seq) return;
    if (!init || init.widget !== true) return fail('unavailable');
    host?.replaceChildren();
    settled = true;
    try {
      handle = mod.startCall({
        container: host as HTMLElement,
        audioContext: audioCtx ?? undefined,
        init,
        booking: !!o.getRileyTicket,
        businessName: o.businessName,
        onClose: () => close(true),
        onRetry: () => {
          handle = null;
          begin();
        },
        onEvent: (name, props) => {
          if (
            name === 'voice_call_failed' &&
            props.code === TOKEN_REJECTED_CODE &&
            attempt === 1
          ) {
            // Only a rejected token is retried (once, with a fresh init, before
            // the browser paints the error). Every other failure shows its copy.
            queueMicrotask(() => {
              if (id !== seq) return;
              const h = handle;
              handle = null;
              h?.end();
              const next = ++seq;
              settled = false;
              // The same context is reused; replace it only if the session closed it.
              if (!audioCtx || audioCtx.state === 'closed') {
                releaseAudio();
                audioCtx = createCallContext();
              }
              setShell(shell(CALL_TEXT.calling));
              void run(next, 2);
            });
            return;
          }
          o.postEvent(name, props);
        },
      });
    } catch {
      return fail('load-failed');
    }
  }

  /** Starts (or restarts) a call. Everything before the first await is synchronous in the tap. */
  function begin(): void {
    const id = ++seq;
    active = true;
    startedAt = Date.now();
    settled = false;
    releaseAudio();
    audioCtx = createCallContext(); // the call's real context, made and resumed inside the tap
    mount();
    setShell(shell(CALL_TEXT.calling));
    void run(id, 1);
  }

  return {
    get active() {
      return active;
    },
    onTap() {
      if (active) return;
      begin();
    },
    end() {
      close(false);
    },
  };
}
