// Test-only fakes for the Web Audio surface jsdom lacks. Imported by tests only.
import { vi, type Mock } from 'vitest';
import type { AudioEnv } from './audio-env';

export class FakeTrack {
  stopped = false;
  enabled = true;
  private listeners: Array<() => void> = [];
  stop = vi.fn(() => {
    this.stopped = true;
  });
  addEventListener(type: string, fn: () => void): void {
    if (type === 'ended') this.listeners.push(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    if (type === 'ended') this.listeners = this.listeners.filter((l) => l !== fn);
  }
  fireEnded(): void {
    this.listeners.slice().forEach((l) => l());
  }
}

export class FakeStream {
  tracks: FakeTrack[];
  constructor(n = 1) {
    this.tracks = Array.from({ length: n }, () => new FakeTrack());
  }
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks;
  }
}

export class FakeNode {
  connect = vi.fn();
  disconnect = vi.fn();
}

export class FakeWorkletNode extends FakeNode {
  port: { onmessage: ((ev: { data: Int16Array }) => void) | null } = { onmessage: null };
}

export class FakeProcessor extends FakeNode {
  onaudioprocess: ((ev: { inputBuffer: { getChannelData(i: number): Float32Array } }) => void) | null = null;
}

export class FakeSource {
  buffer: { duration: number } | null = null;
  onended: (() => void) | null = null;
  connect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

export class FakeContext {
  state: string = 'suspended';
  sampleRate: number;
  currentTime = 0;
  destination = {};
  onstatechange: (() => void) | null = null;
  audioWorklet: { addModule: any } | undefined;
  processor = new FakeProcessor();
  sources: FakeSource[] = [];
  buffers: Array<{ data: Float32Array; rate: number; duration: number }> = [];
  createScriptProcessor: ((size: number, i: number, o: number) => FakeProcessor) | undefined;
  constructor(public options?: AudioContextOptions) {
    this.sampleRate = options?.sampleRate ?? 48000;
    this.audioWorklet = { addModule: vi.fn(async () => undefined) };
    this.createScriptProcessor = vi.fn(() => this.processor);
  }
  resume = vi.fn(async () => {
    this.state = 'running';
  });
  close = vi.fn(async () => {
    this.state = 'closed';
  });
  createMediaStreamSource = vi.fn(() => new FakeNode());
  createGain = vi.fn(() => Object.assign(new FakeNode(), { gain: { value: 1 } }));
  createBuffer = vi.fn((_ch: number, len: number, rate: number) => {
    const b = { data: new Float32Array(len), rate, duration: len / rate, getChannelData: () => b.data };
    this.buffers.push(b);
    return b;
  });
  createBufferSource = vi.fn(() => {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  });
}

export interface FakeEnv extends AudioEnv {
  contexts: FakeContext[];
  streams: FakeStream[];
  workletNodes: FakeWorkletNode[];
}

export function fakeEnv(opts: { sampleRate?: number; tracks?: number } = {}): FakeEnv & {
  createContext: Mock<(...args: any[]) => any>;
  getUserMedia: ReturnType<typeof vi.fn>;
  createObjectURL: ReturnType<typeof vi.fn>;
  revokeObjectURL: ReturnType<typeof vi.fn>;
  createWorkletNode: ReturnType<typeof vi.fn>;
} {
  const env: any = {
    contexts: [] as FakeContext[],
    streams: [] as FakeStream[],
    workletNodes: [] as FakeWorkletNode[],
  };
  env.createContext = vi.fn((o?: AudioContextOptions) => {
    const c = new FakeContext(o);
    if (opts.sampleRate) c.sampleRate = opts.sampleRate;
    env.contexts.push(c);
    return c;
  });
  env.getUserMedia = vi.fn(async () => {
    const s = new FakeStream(opts.tracks ?? 1);
    env.streams.push(s);
    return s;
  });
  env.createObjectURL = vi.fn(() => 'blob:worklet-1');
  env.revokeObjectURL = vi.fn();
  env.createWorkletNode = vi.fn(() => {
    const n = new FakeWorkletNode();
    env.workletNodes.push(n);
    return n;
  });
  return env;
}
