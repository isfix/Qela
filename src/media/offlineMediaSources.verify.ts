import assert from 'node:assert/strict';
import {
  mapWithConcurrency,
  sourcesNeedingReachabilityCheck,
} from './offlineMediaSources';

const ensured = {
  ok: ['/media/uploads/ok'],
  restored: ['/media/uploads/restored-same'],
  missing: ['/media/uploads/missing'],
};
assert.deepEqual(
  sourcesNeedingReachabilityCheck(['/media/uploads/ok'], null),
  ['/media/uploads/ok'],
);
assert.deepEqual(sourcesNeedingReachabilityCheck([
  '/media/uploads/ok',
  '/media/uploads/restored-same',
  '/media/uploads/missing',
  '/media/uploads/restored-different',
  '/media/other',
  'data:video/mp4;base64,AA==',
], ensured).sort(), [
  '/media/uploads/missing',
  '/media/uploads/restored-different',
  '/media/other',
  'data:video/mp4;base64,AA==',
].sort());

let active = 0;
let maxActive = 0;
const mapped = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (value) => {
  active += 1;
  maxActive = Math.max(maxActive, active);
  await Promise.resolve();
  active -= 1;
  return value * 2;
});
assert.deepEqual(mapped, [2, 4, 6, 8, 10]);
assert.equal(maxActive, 2);

console.log('offlineMediaSources.verify: probe deltas and bounded concurrency passed');
