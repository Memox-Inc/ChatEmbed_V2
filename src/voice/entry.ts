// Entry of the second bundle (dist/chat-embed-voice.js). The IIFE global
// MemoxChatEmbedVoice exposes startCall. A later task replaces the body.
import type { CallHandle, StartCallOptions } from './types';

export function startCall(_opts: StartCallOptions): CallHandle {
  throw new Error('not implemented');
}
