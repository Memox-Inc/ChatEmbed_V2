import { describe, expect, it } from 'vitest';
import { COPY, describeMicError, mapCloseCode } from './reasons';

describe('mapCloseCode', () => {
  it.each([
    [4002, 'time-limit'],
    [4429, 'busy'],
    [4402, 'unavailable'],
    [4403, 'unavailable'],
    [4404, 'unavailable'],
    [4500, 'unavailable'],
    [1006, 'dropped'],
    [1000, 'dropped'],
    [4999, 'dropped'],
  ])('code %i -> %s', (code, reason) => {
    expect(mapCloseCode(code)).toBe(reason);
  });
});

describe('describeMicError', () => {
  it.each([
    ['NotAllowedError', 'mic-blocked'],
    ['PermissionDeniedError', 'mic-blocked'],
    ['NotFoundError', 'no-mic'],
    ['DevicesNotFoundError', 'no-mic'],
    ['OverconstrainedError', 'no-mic'],
    ['NotReadableError', 'mic-busy'],
    ['TrackStartError', 'mic-busy'],
    ['AbortError', 'mic-busy'],
  ])('%s -> %s', (name, reason) => {
    expect(describeMicError({ name })).toBe(reason);
  });
  it('maps an unknown error to no-mic', () => {
    expect(describeMicError(new Error('x'))).toBe('no-mic');
    expect(describeMicError(undefined)).toBe('no-mic');
  });
});

describe('COPY', () => {
  it.each([
    ['time-limit', 'Time limit reached', 'This call reached its time limit.'],
    ['busy', 'All lines are busy', 'Please try again in a minute.'],
    ['unavailable', 'Calls are not available right now', 'You can keep chatting here.'],
    ['dropped', 'The call dropped', 'Check your connection and try again.'],
    ['mic-blocked', 'Microphone blocked', 'Allow the microphone for this site in your browser, then try again.'],
    ['no-mic', 'No microphone found', 'Plug one in or turn it on in your device settings, then try again.'],
    ['mic-busy', 'Microphone is busy', 'Close other apps that use it, then try again.'],
    ['mic-lost', 'The microphone stopped working', 'Check it and call again.'],
    ['in-app-browser', 'Open this page in your browser', "Calls don't work inside this app."],
    ['not-supported', 'Calls are not available on this site', 'You can keep chatting here.'],
    ['load-failed', "Couldn't start the call", 'Please try again.'],
    ['visitor', 'Thanks for calling', 'You can keep chatting here.'],
    ['agent', 'Thanks for calling', 'You can keep chatting here.'],
  ] as const)('%s', (reason, headline, line) => {
    expect(COPY.reasons[reason]).toEqual({ headline, line });
  });

  it('has the other strings', () => {
    expect(COPY.label).toBe('AI call');
    expect(COPY.recorded).toBe('This call is recorded');
    expect(COPY.asking).toEqual({ headline: 'Allow your microphone', line: 'Your browser will ask. The call runs here, no phone needed.' });
    expect(COPY.connecting).toBe('Calling…');
    expect(COPY.buttons).toEqual({
      mute: 'Mute', unmute: 'Unmute', end: 'End call', back: 'Back to chat', again: 'Call again', retry: 'Try again',
    });
    expect(COPY.callAria('Acme')).toBe('Call Acme');
  });

  it('never contains "not recorded"', () => {
    expect(JSON.stringify(COPY).toLowerCase()).not.toContain('not recorded');
  });
});
