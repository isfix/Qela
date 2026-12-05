import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  FetchServerRunEventStream,
} from './serverRunFetchEventStream.ts';
import { SERVER_RUN_CAPABILITY_HEADER } from './serverRunProtocol.ts';

const encoder = new TextEncoder();
let requestedUrl = '';
let requestedHeaders = new Headers();
const responseBody = new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(encoder.encode('id: 8\r'));
    controller.enqueue(encoder.encode('\nevent: custom\r\ndata: first\r\ndata: second\r\n\r\n'));
    controller.enqueue(encoder.encode('id: 9\nevent: done\ndata: {"status":"completed"}\n\n'));
    controller.close();
  },
});
const capability = 'a'.repeat(43);
const source = new FetchServerRunEventStream({
  projectId: 'project stream',
  runId: '11111111-1111-4111-8111-111111111111',
  capability,
  after: 7,
  fetch: (async function(this: unknown, input, init) {
    assert.equal(this, undefined, 'native fetch must not receive the stream object as this');
    requestedUrl = String(input);
    requestedHeaders = new Headers(init?.headers);
    return new Response(responseBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    });
  }) as typeof fetch,
});
let opened = false;
let transportErrors = 0;
const received: Array<{ type: string; data: string; id: string }> = [];
source.onopen = () => { opened = true; };
source.addEventListener('error', () => { transportErrors += 1; });
source.addEventListener('custom', (event) => {
  const message = event as MessageEvent<string>;
  received.push({ type: event.type, data: message.data, id: message.lastEventId });
});
const terminal = Promise.withResolvers<void>();
source.addEventListener('done', (event) => {
  const message = event as MessageEvent<string>;
  received.push({ type: event.type, data: message.data, id: message.lastEventId });
  terminal.resolve();
});
await terminal.promise;
await delay(0);
assert(opened);
assert.equal(requestedHeaders.get(SERVER_RUN_CAPABILITY_HEADER), capability);
assert.equal(requestedHeaders.get('Last-Event-ID'), '7');
assert(!requestedUrl.includes(capability), 'the bearer capability never appears in the SSE URL');
assert.match(requestedUrl, /projectId=project%20stream&after=7$/);
assert.deepEqual(received, [
  { type: 'custom', data: 'first\nsecond', id: '8' },
  { type: 'done', data: '{"status":"completed"}', id: '9' },
]);
assert.equal(transportErrors, 0, 'terminal EOF does not schedule a reconnect');

let pendingSignal: AbortSignal | undefined;
let aborted = false;
const pendingSource = new FetchServerRunEventStream({
  projectId: 'project-abort',
  runId: '22222222-2222-4222-8222-222222222222',
  capability,
  after: 0,
  fetch: ((_input, init) => {
    pendingSignal = init?.signal ?? undefined;
    const pending = Promise.withResolvers<Response>();
    pendingSignal?.addEventListener('abort', () => {
      aborted = true;
      pending.reject(new DOMException('aborted', 'AbortError'));
    }, { once: true });
    return pending.promise;
  }) as typeof fetch,
});
let errorsAfterClose = 0;
pendingSource.addEventListener('error', () => { errorsAfterClose += 1; });
await delay(0);
pendingSource.close();
await delay(0);
assert(pendingSignal?.aborted);
assert(aborted);
assert.equal(errorsAfterClose, 0, 'intentional close suppresses transport errors');

// Chunk boundaries must not change how a stream is parsed: a CRLF split across
// two chunks is still one line break, and a line split across chunks is still
// one line.
async function collectChunks(chunks: string[]): Promise<Array<{ type: string; data: string; id: string }>> {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  const stream = new FetchServerRunEventStream({
    projectId: 'project-chunks',
    runId: '33333333-3333-4333-8333-333333333333',
    capability,
    after: 0,
    fetch: (async () => new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    })) as typeof fetch,
  });
  const received: Array<{ type: string; data: string; id: string }> = [];
  const terminal = Promise.withResolvers<void>();
  const collect = (event: Event) => {
    const message = event as MessageEvent<string>;
    received.push({ type: event.type, data: message.data, id: message.lastEventId });
  };
  stream.addEventListener('message', collect);
  stream.addEventListener('custom', collect);
  stream.addEventListener('done', (event) => {
    collect(event);
    terminal.resolve();
  });
  await terminal.promise;
  await delay(0);
  return received;
}

const chunkPayload = 'id: 8\r\nevent: custom\r\ndata: first\r\ndata: second\r\n\r\nid: 9\nevent: done\ndata: {"status":"completed"}\n\n';
const expectedChunks = [
  { type: 'custom', data: 'first\nsecond', id: '8' },
  { type: 'done', data: '{"status":"completed"}', id: '9' },
];
for (let split = 1; split < chunkPayload.length; split += 1) {
  const received = await collectChunks([chunkPayload.slice(0, split), chunkPayload.slice(split)]);
  assert.deepEqual(received, expectedChunks, `a chunk split at ${split} must parse identically`);
}

// A large tool-result event arrives as one very long data line. Rebuilding the
// line one character at a time makes that line the hot path of the whole run.
// A large tool-result event arrives as one very long data line. Rebuilding the
// line one character at a time makes that line the hot path of the whole run.
const BIG_LINE_BYTES = 8 * 1024 * 1024;
const bigPayload = `data: ${'y'.repeat(BIG_LINE_BYTES)}\n\nevent: done\ndata: end\n\n`;
await collectChunks(['event: done\ndata: warmup\n\n']);
const bigStarted = performance.now();
const bigReceived = await collectChunks([bigPayload]);
const bigMs = performance.now() - bigStarted;
assert.equal(bigReceived.length, 2);
assert.equal(bigReceived[0]!.data.length, BIG_LINE_BYTES);

// Reference: the same payload assembled one character at a time. The parser
// must stay well clear of that cost. A ratio is machine independent, unlike a
// wall-clock budget, which only turns into a flaky gate on slow machines.
function assemblePerCharacter(payload: string): number {
  const started = performance.now();
  let line = '';
  for (const character of payload) {
    if (character === '\n') line = '';
    else line += character;
  }
  return performance.now() - started;
}
assemblePerCharacter('warmup');
const referenceMs = assemblePerCharacter(bigPayload);
assert(
  bigMs * 2.5 < referenceMs,
  `parsing a ${BIG_LINE_BYTES / 1024 / 1024}MB SSE line took ${bigMs.toFixed(0)}ms, the per-character reference takes ${referenceMs.toFixed(0)}ms`,
);

console.log('server run fetch event stream verification passed');
