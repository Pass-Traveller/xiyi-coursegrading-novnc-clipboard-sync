const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDiagnostics } = require('../extension/diagnostics.js');

function rig() {
  const data = {};
  const api = {
    runtime: { getManifest: () => ({ version: '1.0.2' }) },
    storage: { session: { get: async key => ({ [key]: data[key] }), set: async value => Object.assign(data, value) } }
  };
  return { data, diagnostics: createDiagnostics(api) };
}

test('diagnostic export retains fixed failure stages and excludes clipboard text and session tokens', async () => {
  const r = rig();
  await r.diagnostics.record({ tabId: 7, event: 'ERROR', operation: 'READ', stage: 'OFFSCREEN_IO', code: 'CLIPBOARD_UNAVAILABLE',
    text: 'PRIVATE SQL', token: 'PRIVATE TOKEN', url: 'http://school/?secret=PRIVATE', error: 'PRIVATE ERROR' });
  const result = await r.diagnostics.export(7, { enabled: true, token: 'PRIVATE TOKEN', documentId: 'PRIVATE DOCUMENT', code: 'READY' });
  assert.equal(result.events[0].stage, 'OFFSCREEN_IO');
  assert.equal(result.events[0].code, 'CLIPBOARD_UNAVAILABLE');
  assert.equal(result.state.enabled, true);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(result.extensionVersion, '1.0.2');
});


test('non-Chinese warnings are retained as fixed diagnostic status codes', async () => {
  const r = rig();
  await r.diagnostics.record({ tabId: 7, event: 'STATUS', stage: 'STATUS', code: 'NON_CHINESE_TEXT', level: 'warning', detail: 'é🙂' });
  const result = await r.diagnostics.export(7, {});
  assert.equal(result.events[0].code, 'NON_CHINESE_TEXT');
  assert.equal(JSON.stringify(result).includes('é🙂'), false);
});

test('diagnostic history is bounded and exports only the selected tab', async () => {
  const r = rig();
  for (let i = 0; i < 230; i++) await r.diagnostics.record({ tabId: i % 2 ? 7 : 8, event: 'STATUS', stage: 'STATUS', code: i % 2 ? 'READY' : 'PAUSED' });
  const result = await r.diagnostics.export(7, {});
  assert.ok(result.events.length <= 200);
  assert.ok(result.events.length > 0);
  assert.ok(result.events.every(event => event.tabId === 7));
});

test('diagnostics storage failures do not become synchronization failures', async () => {
  const diagnostics = createDiagnostics({ storage: { session: { get: async () => { throw new Error('storage unavailable'); } } } });
  await assert.doesNotReject(diagnostics.record({ event: 'ERROR', code: 'SYNC_FAILED' }));
});
