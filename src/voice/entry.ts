// Entry of the second bundle (dist/chat-embed-voice.js). The IIFE global
// MemoxChatEmbedVoice exposes startCall.
import type { CallHandle, StartCallOptions } from './types';
import { createCallSession, defaultSessionDeps } from './session';
import { createCallScreen } from './call-screen';
import { CALL_SCREEN_CSS } from './call-screen-css';

const STYLE_ID = 'mcxv-styles';

/** Put the call screen CSS in the widget's shadow root (once). */
function injectStyles(container: HTMLElement): void {
  const root = container.getRootNode();
  const scope: ParentNode = root instanceof ShadowRoot ? root : container;
  if (scope.querySelector(`#${STYLE_ID}`)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CALL_SCREEN_CSS;
  scope.appendChild(style);
}

export function startCall(opts: StartCallOptions): CallHandle {
  injectStyles(opts.container);
  let done = false;
  let session: ReturnType<typeof createCallSession> | null = null;

  const screen = createCallScreen({
    container: opts.container,
    businessName: opts.businessName,
    maxCallSeconds: opts.init.maxCallSeconds,
    recorded: opts.init.recorded === true,
    onClose: () => handle.end(() => opts.onClose()),
    onRetry: () => handle.end(() => opts.onRetry()),
    onEnd: () => session?.end(),
    onMute: (m) => session?.setMuted(m),
    onEvent: opts.onEvent,
  });

  session = createCallSession({
    booking: opts.booking,
    init: opts.init,
    deps: defaultSessionDeps(opts.audioContext),
    onState: (s, reason, code) => screen.setState(s, reason, code),
    onTranscript: (line) => screen.addTranscript(line),
    onTick: (left) => screen.setSecondsLeft(left),
  });

  const handle = {
    end(after?: () => void): void {
      if (!done) {
        done = true;
        screen.destroy(); // first, so ending the session never renders or focuses a dead screen
        session?.end();
      }
      after?.();
    },
  };

  // No await before this line. The gesture-bound step (creating and resuming
  // the AudioContext) already happened in the visitor's tap, in the chat
  // bundle; it is passed in as opts.audioContext and adopted here.
  void session.start();

  return { end: () => handle.end() };
}
