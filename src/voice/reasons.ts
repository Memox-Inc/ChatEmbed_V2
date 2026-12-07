import type { CallEndReason } from './types';

/** Map a websocket close code received while a call is live to a reason. */
export function mapCloseCode(code: number): CallEndReason {
  switch (code) {
    case 4002:
      return 'time-limit';
    case 4429:
      return 'busy';
    case 4402:
    case 4403:
    case 4404:
    case 4500:
      return 'unavailable';
    default:
      return 'dropped';
  }
}

/** Map a getUserMedia rejection to a reason. Unknown errors read as "no microphone". */
export function describeMicError(err: unknown): CallEndReason {
  const name = (err as { name?: string } | null | undefined)?.name;
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'mic-blocked';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'mic-busy';
    default:
      return 'no-mic';
  }
}

export interface ReasonCopy {
  headline: string;
  line: string;
}

const KEEP_CHATTING = 'You can keep chatting here.';
const THANKS: ReasonCopy = { headline: 'Thanks for calling', line: KEEP_CHATTING };

const reasons: Record<CallEndReason, ReasonCopy> = {
  visitor: THANKS,
  agent: THANKS,
  'time-limit': { headline: 'Time limit reached', line: 'This call reached its time limit.' },
  busy: { headline: 'All lines are busy', line: 'Please try again in a minute.' },
  unavailable: { headline: 'Calls are not available right now', line: KEEP_CHATTING },
  dropped: { headline: 'The call dropped', line: 'Check your connection and try again.' },
  'mic-blocked': {
    headline: 'Microphone blocked',
    line: 'Allow the microphone for this site in your browser, then try again.',
  },
  'no-mic': {
    headline: 'No microphone found',
    line: 'Plug one in or turn it on in your device settings, then try again.',
  },
  'mic-busy': { headline: 'Microphone is busy', line: 'Close other apps that use it, then try again.' },
  'mic-lost': { headline: 'The microphone stopped working', line: 'Check it and call again.' },
  'in-app-browser': { headline: 'Open this page in your browser', line: "Calls don't work inside this app." },
  'not-supported': { headline: 'Calls are not available on this site', line: KEEP_CHATTING },
  'load-failed': { headline: "Couldn't start the call", line: 'Please try again.' },
};

export const COPY = {
  label: 'AI call',
  recorded: 'This call is recorded',
  asking: {
    headline: 'Allow your microphone',
    line: 'Your browser will ask. The call runs here, no phone needed.',
  } as ReasonCopy,
  connecting: 'Calling…',
  reasons,
  buttons: {
    mute: 'Mute',
    unmute: 'Unmute',
    end: 'End call',
    back: 'Back to chat',
    again: 'Call again',
    retry: 'Try again',
  },
  callAria: (businessName: string): string => `Call ${businessName}`,
};
