// Shared voice types. Type-only exports: erased at build time, so importing
// them from the chat bundle adds nothing.

export interface VoiceInit {
  wsUrl: string;
  maxCallSeconds: number;
  widget: boolean;
  recorded: boolean;
}

export type CallState = 'idle' | 'requesting-mic' | 'connecting' | 'live' | 'ended' | 'error';

export type CallEndReason =
  | 'visitor'
  | 'agent'
  | 'time-limit'
  | 'no-mic'
  | 'mic-blocked'
  | 'mic-busy'
  | 'mic-lost'
  | 'in-app-browser'
  | 'busy'
  | 'unavailable'
  | 'dropped'
  | 'not-supported'
  | 'load-failed';

export interface AudioIn {
  start(onFrame: (pcm16: ArrayBuffer) => void, onLost: () => void): Promise<void>;
  stop(): void;
}

export interface AudioOut {
  play(pcm16: ArrayBuffer, sampleRate: number): void;
  flush(): void;
  stop(): void;
}

export type VoiceEventName = 'voice_call_started' | 'voice_call_ended' | 'voice_call_failed';

export interface StartCallOptions {
  booking?: boolean;
  container: HTMLElement;
  /**
   * The AudioContext the call uses, created and resumed by the chat bundle
   * synchronously inside the visitor's tap (the only place a gesture is
   * guaranteed). The chat bundle owns it and closes it.
   */
  audioContext?: AudioContext;
  init: VoiceInit;
  businessName: string;
  onClose(): void;
  /** "Call again" / "Try again": the host starts a new call (each call needs a fresh init). */
  onRetry(): void;
  onEvent(name: VoiceEventName, props: Record<string, unknown>): void;
}

export interface CallHandle {
  end(): void;
}

export interface VoiceModule {
  startCall(opts: StartCallOptions): CallHandle;
}
