import assert from 'node:assert/strict';
import { extractAsrFromFile } from './client-asr-extract';

class FakeTrack {
  stopped = 0;
  readonly kind: 'audio' | 'video';
  constructor(kind: 'audio' | 'video') { this.kind = kind; }
  stop(): void { this.stopped += 1; }
}

const audioTrack = new FakeTrack('audio');
const videoTrack = new FakeTrack('video');
const tracks = [audioTrack, videoTrack];

class FakeMediaStream {
  private readonly source: FakeTrack[];
  constructor(source: FakeTrack[]) { this.source = source; }
  getTracks(): FakeTrack[] { return this.source; }
  getAudioTracks(): FakeTrack[] { return this.source.filter((track) => track.kind === 'audio'); }
}

let playCalls = 0;
const fakeVideo = {
  muted: false,
  volume: 1,
  playsInline: false,
  preload: '',
  playbackRate: 1,
  ended: false,
  paused: true,
  onloadedmetadata: undefined as (() => void) | undefined,
  onerror: undefined as (() => void) | undefined,
  onended: undefined as (() => void) | undefined,
  set src(_value: string) { queueMicrotask(() => this.onloadedmetadata?.()); },
  get src(): string { return ''; },
  play: async () => {
    playCalls += 1;
    fakeVideo.paused = false;
    fakeVideo.ended = true;
  },
  pause: () => { fakeVideo.paused = true; },
  removeAttribute: () => undefined,
  load: () => undefined,
  captureStream: () => new FakeMediaStream(tracks),
};

class FakeRecorder {
  static isTypeSupported(): boolean { return true; }
  state: 'inactive' | 'recording' = 'inactive';
  ondataavailable: ((event: { data: Blob }) => void) | undefined;
  onstop: (() => void) | undefined;
  onerror: (() => void) | undefined;
  start(): void {
    this.state = 'recording';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['x'.repeat(512)], { type: 'audio/webm' }) });
    });
  }
  stop(): void {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    queueMicrotask(() => this.onstop?.());
  }
}

const globals = globalThis as Record<string, unknown>;
const originalFetch = globals.fetch;
const originalDocument = globals.document;
const originalMediaRecorder = globals.MediaRecorder;
const originalMediaStream = globals.MediaStream;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

globals.document = { createElement: () => fakeVideo };
globals.MediaRecorder = FakeRecorder;
globals.MediaStream = FakeMediaStream;
URL.createObjectURL = () => 'blob:asr-capture-test';
URL.revokeObjectURL = () => undefined;
globals.fetch = async () => new Response(JSON.stringify({ path: '/media/uploads/asr-capture.webm' }), {
  status: 200,
  headers: { 'content-type': 'application/json' },
});

try {
  const file = new File([new Uint8Array(1)], 'clip.mp4', { type: 'video/mp4' });
  const path = await extractAsrFromFile(file, 'video');
  assert.equal(path, '/media/uploads/asr-capture.webm', 'the captured clip is uploaded');
  assert.equal(playCalls, 1, 'the video is played once for capture');
  assert.equal(audioTrack.stopped, 1, 'the captured audio track is stopped');
  assert.equal(videoTrack.stopped, 1, 'the captured video track is stopped');
  console.log('client ASR capture lifecycle verification passed');
} finally {
  globals.fetch = originalFetch;
  globals.document = originalDocument;
  globals.MediaRecorder = originalMediaRecorder;
  globals.MediaStream = originalMediaStream;
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
}
