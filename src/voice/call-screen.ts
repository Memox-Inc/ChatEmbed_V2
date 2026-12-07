// The call screen: plain DOM, themed through the widget's CSS variables.
// It holds no call logic; entry.ts feeds it session state and wires buttons.
import type { CallEndReason, CallState, VoiceEventName } from './types';
import type { TranscriptSpeaker } from './session';
import { COPY } from './reasons';

const MERGE_GAP_MS = 5000; // same-speaker fragments closer than this form one line
const MAX_LINES = 200;

export interface CallScreenOptions {
  container: HTMLElement;
  businessName: string;
  maxCallSeconds: number;
  recorded: boolean;
  onClose(): void;
  onRetry(): void;
  onEnd(): void;
  onMute(muted: boolean): void;
  onEvent(name: VoiceEventName, props: Record<string, unknown>): void;
  now?(): number;
}

export interface CallScreen {
  readonly element: HTMLElement;
  setState(s: CallState, reason?: CallEndReason, code?: number): void;
  addTranscript(line: { speaker: TranscriptSpeaker; text: string }): void;
  setSecondsLeft(secondsLeft: number): void;
  focusHeading(): void;
  destroy(): void;
}

interface Line {
  speaker: TranscriptSpeaker;
  text: string;
  at: number;
  el: HTMLElement;
}

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function createCallScreen(o: CallScreenOptions): CallScreen {
  const now = o.now ?? (() => Date.now());
  const root = el('section', 'mcxv-screen');
  root.setAttribute('aria-label', COPY.callAria(o.businessName));
  const stage = el('div', 'mcxv-stage');
  const transcript = el('div', 'mcxv-transcript');
  transcript.setAttribute('aria-live', 'polite');
  transcript.hidden = true;
  const actions = el('div', 'mcxv-actions');
  root.append(stage, transcript, actions);
  o.container.appendChild(root);

  let state: CallState = 'idle';
  let muted = false;
  let liveAt: number | null = null;
  let secondsLeft = o.maxCallSeconds;
  let startedEmitted = false;
  let timerEl: HTMLElement | null = null;
  let heading: HTMLElement | null = null;
  const lines: Line[] = [];
  let destroyed = false;

  function button(label: string, onClick: () => void, variant?: 'primary' | 'end'): HTMLButtonElement {
    const b = el('button', 'mcxv-btn' + (variant ? ` mcxv-btn--${variant}` : ''), label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  const createdAt = now();
  const timerSeconds = (): number => o.maxCallSeconds - secondsLeft;
  const liveSeconds = (): number => (liveAt === null ? 0 : Math.floor((now() - liveAt) / 1000));

  function render(reason?: CallEndReason): void {
    stage.replaceChildren();
    actions.replaceChildren();
    timerEl = null;
    root.className = `mcxv-screen mcxv-screen--${state}`;

    let headline: string;
    let line: string | null = null;
    let showLabel = true;
    switch (state) {
      case 'idle':
      case 'requesting-mic':
        headline = COPY.asking.headline;
        line = COPY.asking.line;
        break;
      case 'connecting':
        headline = COPY.connecting;
        break;
      case 'live':
        headline = o.businessName;
        break;
      default: {
        const copy = COPY.reasons[reason ?? (state === 'error' ? 'unavailable' : 'visitor')];
        headline = copy.headline;
        line = copy.line;
        showLabel = false;
      }
    }

    if (showLabel) stage.appendChild(el('div', 'mcxv-tag', COPY.label));
    heading = el('h2', 'mcxv-head', headline);
    heading.tabIndex = -1;
    stage.appendChild(heading);
    if (line) stage.appendChild(el('p', 'mcxv-line', line));

    if (state === 'live') {
      timerEl = el('div', 'mcxv-timer', formatClock(timerSeconds()));
      timerEl.setAttribute('role', 'timer');
      stage.appendChild(timerEl);
      if (o.recorded) stage.appendChild(el('div', 'mcxv-rec', COPY.recorded));
    } else if (state === 'ended' && liveAt !== null) {
      stage.appendChild(el('div', 'mcxv-rec', formatClock(liveSeconds())));
    }

    transcript.hidden = lines.length === 0 || state === 'requesting-mic' || state === 'connecting' || state === 'idle';

    if (state === 'live') {
      const mute = button(muted ? COPY.buttons.unmute : COPY.buttons.mute, () => {
        muted = !muted;
        mute.textContent = muted ? COPY.buttons.unmute : COPY.buttons.mute;
        mute.setAttribute('aria-pressed', String(muted));
        o.onMute(muted);
      });
      mute.setAttribute('aria-pressed', String(muted));
      actions.append(mute, button(COPY.buttons.end, o.onEnd, 'end'));
    } else if (state === 'connecting') {
      actions.appendChild(button(COPY.buttons.end, o.onEnd, 'end'));
    } else if (state === 'ended') {
      actions.append(button(COPY.buttons.back, o.onClose), button(COPY.buttons.again, o.onRetry, 'primary'));
    } else if (state === 'error') {
      actions.append(button(COPY.buttons.back, o.onClose), button(COPY.buttons.retry, o.onRetry, 'primary'));
    } else {
      actions.appendChild(button(COPY.buttons.back, o.onClose));
    }
  }

  function scrollDown(): void {
    transcript.scrollTop = transcript.scrollHeight;
  }

  render();

  return {
    element: root,
    setState(s, reason, code) {
      const prev = state;
      state = s;
      if (s === 'live') {
        liveAt = now();
        secondsLeft = o.maxCallSeconds;
        if (!startedEmitted) {
          startedEmitted = true;
          o.onEvent('voice_call_started', {});
        }
      }
      // Once destroyed the DOM is gone: no render, no focus. Events still flow.
      if (!destroyed) {
        render(reason);
        this.focusHeading();
      }
      if (prev === s) return;
      const r = reason ?? 'visitor';
      if (s === 'ended' && liveAt === null) {
        // Closed before the call ever went live: a cancellation, not a call.
        o.onEvent('voice_call_failed', { reason: 'cancelled', ms: now() - createdAt });
      } else if (s === 'ended') {
        o.onEvent('voice_call_ended', { seconds: liveSeconds(), reason: r });
      } else if (s === 'error') {
        const props: Record<string, unknown> = { reason: r, ms: now() - createdAt };
        if (code !== undefined) props.code = code;
        o.onEvent('voice_call_failed', props);
      }
    },
    addTranscript(line) {
      const at = now();
      const last = lines[lines.length - 1];
      if (last && last.speaker === line.speaker && line.speaker !== 'system' && at - last.at < MERGE_GAP_MS) {
        last.text = (last.text + line.text).replace(/ {2,}/g, ' ');
        last.at = at;
        last.el.textContent = last.text;
      } else {
        const e = el('div', `mcxv-msg mcxv-msg--${line.speaker}`, line.text);
        lines.push({ speaker: line.speaker, text: line.text, at, el: e });
        transcript.appendChild(e);
        if (lines.length > MAX_LINES) lines.shift()?.el.remove();
      }
      if (state === 'live' || state === 'ended') transcript.hidden = false;
      scrollDown();
    },
    setSecondsLeft(n) {
      secondsLeft = n;
      if (timerEl) timerEl.textContent = formatClock(timerSeconds());
    },
    focusHeading() {
      heading?.focus();
    },
    destroy() {
      destroyed = true;
      root.remove();
    },
  };
}
