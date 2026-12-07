import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCallScreen, formatClock, type CallScreenOptions } from './call-screen';
import { COPY } from './reasons';

let t = 0;
let container: HTMLElement;

function make(over: Partial<CallScreenOptions> = {}) {
  const o = {
    container,
    businessName: 'Acme Dental',
    maxCallSeconds: 180,
    recorded: false,
    onClose: vi.fn(),
    onRetry: vi.fn(),
    onEnd: vi.fn(),
    onMute: vi.fn(),
    onEvent: vi.fn(),
    now: () => t,
  };
  return { o, screen: createCallScreen({ ...o, ...over }) };
}

const buttons = (c: HTMLElement) => Array.from(c.querySelectorAll('button')).map((b) => b.textContent);
const head = (c: HTMLElement) => c.querySelector('h2')!.textContent;

beforeEach(() => {
  t = 1000;
  container = document.createElement('div');
  document.body.replaceChildren(container);
});

describe('call screen states', () => {
  it('requesting-mic: asking copy and Back to chat', () => {
    const { screen } = make();
    screen.setState('requesting-mic');
    expect(head(container)).toBe(COPY.asking.headline);
    expect(container.textContent).toContain(COPY.asking.line);
    expect(buttons(container)).toEqual([COPY.buttons.back]);
  });

  it('connecting: Calling… and End call', () => {
    const { screen } = make();
    screen.setState('connecting');
    expect(head(container)).toBe('Calling…');
    expect(buttons(container)).toEqual([COPY.buttons.end]);
  });

  it('live: timer, Mute and End call as real buttons', () => {
    const { screen, o } = make();
    screen.setState('live');
    screen.setSecondsLeft(138);
    expect(container.querySelector('[role="timer"]')!.textContent).toBe('0:42');
    expect(buttons(container)).toEqual([COPY.buttons.mute, COPY.buttons.end]);
    const [mute, end] = Array.from(container.querySelectorAll('button'));
    expect(mute.tagName).toBe('BUTTON');
    mute.click();
    expect(o.onMute).toHaveBeenCalledWith(true);
    expect(mute.textContent).toBe(COPY.buttons.unmute);
    end.click();
    expect(o.onEnd).toHaveBeenCalled();
  });

  it('ended: thanks copy, Back to chat and Call again', () => {
    const { screen, o } = make();
    screen.setState('ended', 'visitor');
    expect(head(container)).toBe('Thanks for calling');
    expect(buttons(container)).toEqual([COPY.buttons.back, COPY.buttons.again]);
    const [back, again] = Array.from(container.querySelectorAll('button'));
    back.click();
    expect(o.onClose).toHaveBeenCalledTimes(1);
    again.click();
    expect(o.onRetry).toHaveBeenCalledTimes(1);
  });

  it('error: reason copy, Back to chat and Try again, no codes', () => {
    const { screen, o } = make();
    screen.setState('error', 'mic-blocked');
    expect(head(container)).toBe(COPY.reasons['mic-blocked'].headline);
    expect(container.textContent).toContain(COPY.reasons['mic-blocked'].line);
    expect(container.textContent).not.toMatch(/\b4\d{3}\b/);
    expect(buttons(container)).toEqual([COPY.buttons.back, COPY.buttons.retry]);
    Array.from(container.querySelectorAll('button'))[1].click();
    expect(o.onRetry).toHaveBeenCalled();
  });

  it('shows the recorded line only when recorded is true', () => {
    const a = make({ recorded: true });
    a.screen.setState('live');
    expect(container.textContent).toContain('This call is recorded');
    a.screen.destroy();
    const b = make({ recorded: false });
    b.screen.setState('live');
    expect(container.textContent).not.toMatch(/record/i);
  });

  it('transcript region is aria-live polite', () => {
    make();
    expect(container.querySelector('.mcxv-transcript')!.getAttribute('aria-live')).toBe('polite');
  });

  it('moves focus to the heading', () => {
    const { screen } = make();
    screen.setState('requesting-mic');
    expect(document.activeElement).toBe(container.querySelector('h2'));
  });
});

describe('transcript merging', () => {
  it('merges same-speaker fragments under 5 s apart, splits on speaker change or gap', () => {
    const { screen } = make();
    screen.setState('live');
    screen.addTranscript({ speaker: 'agent', text: 'Hello, ' });
    t += 2000;
    screen.addTranscript({ speaker: 'agent', text: 'how can I help?' });
    expect(container.querySelectorAll('.mcxv-msg')).toHaveLength(1);
    expect(container.querySelector('.mcxv-msg')!.textContent).toBe('Hello, how can I help?');
    t += 1000;
    screen.addTranscript({ speaker: 'visitor', text: 'Book me in' });
    expect(container.querySelectorAll('.mcxv-msg')).toHaveLength(2);
    t += 6000;
    screen.addTranscript({ speaker: 'visitor', text: 'Please' });
    expect(container.querySelectorAll('.mcxv-msg')).toHaveLength(3);
  });

  it('gap is measured from the latest fragment, not the first', () => {
    const { screen } = make();
    screen.setState('live');
    for (let i = 0; i < 4; i++) {
      screen.addTranscript({ speaker: 'agent', text: 'x' });
      t += 4000;
    }
    expect(container.querySelectorAll('.mcxv-msg')).toHaveLength(1);
  });
});

describe('events', () => {
  it('voice_call_started fires once on live', () => {
    const { screen, o } = make();
    screen.setState('connecting');
    screen.setState('live');
    screen.setState('live');
    expect(o.onEvent.mock.calls.filter((c) => c[0] === 'voice_call_started')).toHaveLength(1);
  });

  it('voice_call_ended carries seconds and reason', () => {
    const { screen, o } = make();
    screen.setState('live');
    t += 42_000;
    screen.setState('ended', 'agent');
    expect(o.onEvent).toHaveBeenCalledWith('voice_call_ended', { seconds: 42, reason: 'agent' });
  });

  it('voice_call_failed carries reason and ms since start', () => {
    const { screen, o } = make();
    screen.setState('connecting');
    t += 900;
    screen.setState('error', 'unavailable');
    expect(o.onEvent).toHaveBeenCalledWith('voice_call_failed', { reason: 'unavailable', ms: 900 });
  });
});

describe('cancel, code and teardown', () => {
  it('ending before live is a cancellation, not voice_call_ended', () => {
    const { screen, o } = make();
    screen.setState('requesting-mic');
    t += 300;
    screen.setState('ended', 'visitor');
    expect(o.onEvent).toHaveBeenCalledWith('voice_call_failed', { reason: 'cancelled', ms: 300 });
    expect(o.onEvent.mock.calls.map((c) => c[0])).not.toContain('voice_call_ended');
  });

  it('includes the raw close code in voice_call_failed when given', () => {
    const { screen, o } = make();
    screen.setState('connecting');
    screen.setState('error', 'unavailable', 4404);
    expect(o.onEvent).toHaveBeenCalledWith('voice_call_failed', { reason: 'unavailable', ms: 0, code: 4404 });
  });

  it('does not focus or render once destroyed, but still reports the event', () => {
    const { screen, o } = make();
    screen.setState('live');
    screen.destroy();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    t += 5000;
    screen.setState('ended', 'visitor');
    expect(document.activeElement).toBe(outside);
    expect(o.onEvent).toHaveBeenCalledWith('voice_call_ended', { seconds: 5, reason: 'visitor' });
  });
});

describe('formatClock', () => {
  it('formats m:ss', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(65)).toBe('1:05');
  });
});
