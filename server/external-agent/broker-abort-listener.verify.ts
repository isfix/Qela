import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import {
  editorBinding,
  invokeEditorTool,
  nextEditorCall,
  registerEditor,
  resetExternalAgentBrokerForTest,
  settleEditorCall,
} from './broker';

const projectId = 'broker-abort-listener-project';
const editorId = 'broker-abort-listener-editor';
const revision = 'v1-broker-abort-listener';
const tools = [{ name: 'read_timeline', input_schema: { type: 'object' as const, properties: {} } }];

resetExternalAgentBrokerForTest();
registerEditor(projectId, editorId, revision, tools);
const binding = editorBinding(projectId);
assert(binding, 'editor registration exposes a binding');

const controller = new AbortController();
const result = invokeEditorTool(
  'broker-abort-listener-owner',
  binding,
  'read_timeline',
  {},
  undefined,
  controller.signal,
);
const call = await nextEditorCall(
  projectId,
  editorId,
  revision,
  new AbortController().signal,
);
assert(call, 'the queued call is dispatched');
assert.equal(
  getEventListeners(controller.signal, 'abort').length,
  1,
  'the call watches its client abort signal while it is pending',
);

assert.equal(settleEditorCall(call.id, 'applied', { fps: 30 }), true);
assert.deepEqual(await result, { fps: 30 });
assert.equal(
  getEventListeners(controller.signal, 'abort').length,
  0,
  'a normally settled call removes its abort listener instead of retaining it for the signal lifetime',
);

resetExternalAgentBrokerForTest();
console.log('broker abort listener verification passed');
