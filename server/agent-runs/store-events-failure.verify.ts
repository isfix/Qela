import assert from 'node:assert/strict';
import { createRun, isRunTerminal, resetServerRunStoreForTest } from './store';
import { pushRunEvent, type StoreEventDependencies } from './store-events';

resetServerRunStoreForTest();

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
process.on('unhandledRejection', onUnhandled);

const run = createRun({
  projectId: 'store-event-mirror-failure',
  sessionGeneration: 'legacy',
  provider: 'deepseek',
  model: 'test-model',
});

const dependencies: StoreEventDependencies = {
  mirror: () => Promise.reject(new Error('event mirror failed')),
  flushRunPersistence: async () => undefined,
  isRunTerminal,
  pruneRuns: () => undefined,
};

try {
  pushRunEvent(dependencies, run, 'text-delta', { text: 'hello' });
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 50);
  await promise;
  assert.deepEqual(
    unhandled,
    [],
    'a rejected event mirror is handled by the run instead of becoming an unhandled rejection',
  );
  assert.equal(run.error, 'event mirror failed', 'the persistence failure is recorded on the run');
} finally {
  process.off('unhandledRejection', onUnhandled);
  resetServerRunStoreForTest();
}

console.log('store event persistence failure verification passed');
