// Runnable check: `npx tsx src/agent/tools/frames-tool.verify.ts`.
import assert from 'node:assert/strict';
import { sourceWindowForTimelineRange } from '../../editor/sourceLimit';
import { constrainSourceFrameArgs, explicitSourceTimesMs, renderStillBudgetMs } from './frames-tool';
import { extractBlobContactSheet } from './blob-frames';
import { FRAMES_TOOL_SCHEMAS } from './schemas/frames-tool';

const window = sourceWindowForTimelineRange(
  { srcInFrame: 10, playbackRate: 2 },
  0,
  15,
);
assert.deepEqual(window, { startFrame: 10, endFrame: 40 });
assert.deepEqual(
  constrainSourceFrameArgs({ frames: [0, 20, 99] }, window, 30).frames,
  [10, 20, 39],
  'source-frame requests are clamped to the speed/trim-aware visible window',
);
assert.deepEqual(
  constrainSourceFrameArgs({ seconds: [0, 1, 2] }, window, 30).seconds,
  [10 / 30, 1, 39 / 30],
  'source seconds stay source coordinates rather than timeline-local coordinates',
);
const ranged = constrainSourceFrameArgs({}, window, 30);
assert.equal(ranged.fromSeconds, 10 / 30);
assert.equal(ranged.toSeconds, 40 / 30);
assert.deepEqual(
  explicitSourceTimesMs({ seconds: [0, 1, 2, 3, 4, 5, 6, 7, 8, Number.NaN] }, 30),
  [0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000],
  'every renderer enforces the eight-frame context budget for explicit coordinates',
);

const timelineSchema = FRAMES_TOOL_SCHEMAS.find((schema) => schema.name === 'view_timeline_frames')!;
const assetSchema = FRAMES_TOOL_SCHEMAS.find((schema) => schema.name === 'view_asset_frames')!;
assert.match(timelineSchema.description ?? '', /ABSOLUTE TIMELINE/);
assert.match(assetSchema.description ?? '', /SOURCE-MEDIA/);
assert.ok('itemId' in (assetSchema.input_schema.properties ?? {}));
const sourceTimesSchema = assetSchema.input_schema.properties?.sourceTimesMs as { maxItems?: number };
assert.equal(sourceTimesSchema.maxItems, 8);

// Still renders are bounded so a composition that never settles returns an error.
assert.equal(renderStillBudgetMs(1), 75_000);
assert.ok(renderStillBudgetMs(8) > renderStillBudgetMs(1), 'more frames get more time');
assert.equal(renderStillBudgetMs(100), 240_000, 'the budget is capped');

console.log('frames-tool.verify: explicit coordinate spaces and visible source-window clamping ok');

// ── blob contact sheet lifecycle ────────────────────────────────────────────
// extractBlobContactSheet loads a <video> from a blob:/data: URL and seeks it
// once per sample. Every seek attaches a seeked + error listener to the SAME
// element, and the loaded element must be released again on every exit path,
// otherwise the decoded blob stays resident and stale listeners pile up.
type FakeListener = {
  type: string;
  fn: EventListenerOrEventListenerObject;
  once: boolean;
};

class FakeVideoElement {
  muted = false;
  playsInline = false;
  preload = '';
  crossOrigin: string | null = null;
  duration = 10;
  videoWidth = 320;
  videoHeight = 180;
  loadCalls = 0;
  /** Error listeners already attached when the element finished loading. */
  baselineErrorListeners = 0;
  private srcValue = '';
  private currentTimeValue = 0;
  private listeners: FakeListener[] = [];

  get src(): string {
    return this.srcValue;
  }

  set src(value: string) {
    this.srcValue = value;
    queueMicrotask(() => {
      this.dispatch('loadedmetadata');
      this.baselineErrorListeners = this.listenerCount('error');
    });
  }

  get currentTime(): number {
    return this.currentTimeValue;
  }

  set currentTime(value: number) {
    this.currentTimeValue = value;
    queueMicrotask(() => this.dispatch('seeked'));
  }

  addEventListener(
    type: string,
    fn: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (!fn) return;
    const once = options === true || (typeof options === 'object' && options.once === true);
    this.listeners.push({ type, fn, once });
  }

  removeEventListener(type: string, fn: EventListenerOrEventListenerObject | null): void {
    this.listeners = this.listeners.filter((entry) => !(entry.type === type && entry.fn === fn));
  }

  listenerCount(type: string): number {
    return this.listeners.filter((entry) => entry.type === type).length;
  }

  dispatch(type: string): void {
    for (const entry of this.listeners.filter((candidate) => candidate.type === type)) {
      if (entry.once) this.removeEventListener(entry.type, entry.fn);
      const event = { type } as unknown as Event;
      if (typeof entry.fn === 'function') entry.fn(event);
      else entry.fn.handleEvent(event);
    }
  }

  removeAttribute(name: string): void {
    if (name === 'src') this.srcValue = '';
  }

  load(): void {
    this.loadCalls += 1;
  }
}

const fakeContext = {
  fillStyle: '',
  font: '',
  fillRect() {},
  drawImage() {},
  fillText() {},
};

class FakeCanvas {
  width = 0;
  height = 0;
  private readonly contextAvailable: boolean;

  constructor(contextAvailable: boolean) {
    this.contextAvailable = contextAvailable;
  }

  getContext(): typeof fakeContext | null {
    return this.contextAvailable ? fakeContext : null;
  }

  toDataURL(): string {
    return 'data:image/jpeg;base64,QUJD';
  }
}

const createdVideos: FakeVideoElement[] = [];
let canvasContextAvailable = true;
const fakeDocument = {
  createElement(tag: string): unknown {
    if (tag === 'video') {
      const video = new FakeVideoElement();
      createdVideos.push(video);
      return video;
    }
    if (tag === 'canvas') return new FakeCanvas(canvasContextAvailable);
    throw new Error(`unexpected element: ${tag}`);
  },
} as unknown as Document;

const previousDocument = globalThis.document;
globalThis.document = fakeDocument;
try {
  // 1) A seek must not leave listeners behind on the reused video element.
  const sheet = await extractBlobContactSheet('blob:fake-video', { sourceTimesMs: [1250, 1250] });
  assert.ok(sheet, 'the contact sheet is built for a reachable blob video');
  assert.equal(sheet.labels.length, 2);
  const seekVideo = createdVideos[0]!;
  assert.equal(
    seekVideo.listenerCount('error'),
    seekVideo.baselineErrorListeners,
    'a finished seek must not leave an error listener attached to the reused video element',
  );
  assert.equal(
    seekVideo.listenerCount('seeked'),
    0,
    'a finished seek must not leave a seeked listener attached to the reused video element',
  );

  // 2) Every requested time was unusable → the loaded video must still be released.
  const beforeSkipped = createdVideos.length;
  const skipped = await extractBlobContactSheet('blob:fake-video', { sourceTimesMs: [-1] });
  assert.equal(skipped, null, 'a contact sheet without sample times returns null');
  const skippedVideo = createdVideos[beforeSkipped]!;
  assert.equal(skippedVideo.src, '', 'a skipped contact sheet must release the video source');
  assert.ok(skippedVideo.loadCalls >= 1, 'a skipped contact sheet must reset the video element');

  // 3) No 2D context → the loaded video must still be released.
  canvasContextAvailable = false;
  const beforeNoContext = createdVideos.length;
  const noContext = await extractBlobContactSheet('blob:fake-video', { count: 2 });
  assert.equal(noContext, null, 'a contact sheet without a 2D context returns null');
  const noContextVideo = createdVideos[beforeNoContext]!;
  assert.equal(noContextVideo.src, '', 'a contact sheet without a 2D context must release the video source');
  assert.ok(noContextVideo.loadCalls >= 1, 'a contact sheet without a 2D context must reset the video element');
  canvasContextAvailable = true;
} finally {
  globalThis.document = previousDocument;
}

console.log('frames-tool.verify: blob contact sheet video/listener lifecycle ok');
