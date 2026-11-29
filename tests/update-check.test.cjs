const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createReleaseChecker, compareVersions } = require('../extension/update-check.js');

function rig(response) {
  const values = {};
  const chrome = {
    runtime: { getManifest: () => ({ version: '1.0.6' }) },
    storage: { local: {
      get: async key => ({ [key]: values[key] }),
      set: async data => Object.assign(values, data),
      remove: async key => { delete values[key]; }
    } }
  };
  const fetchImpl = async () => ({ ok: true, json: async () => response });
  return { values, checker: createReleaseChecker(chrome, fetchImpl) };
}

test('semantic versions compare numerically', () => {
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
  assert.equal(compareVersions('v1.0.6', '1.0.6'), 0);
  assert.equal(compareVersions('1.0.5', '1.0.6'), -1);
});

test('newer GitHub release is stored as an available update', async () => {
  const r = rig({ tag_name: 'v1.0.7', name: '修复剪贴板同步', html_url: 'https://github.com/Pass-Traveller/xiyi-coursegrading-novnc-clipboard-sync/releases/tag/v1.0.7' });
  const result = await r.checker.check();
  assert.equal(result.available, true);
  assert.equal(r.values.xiyiUpdate.version, '1.0.7');
  assert.equal(r.values.xiyiUpdate.url.endsWith('/v1.0.7'), true);
});

test('same or older release clears a stale update', async () => {
  const r = rig({ tag_name: 'v1.0.6', html_url: 'https://github.com/Pass-Traveller/xiyi-coursegrading-novnc-clipboard-sync/releases/tag/v1.0.6' });
  r.values.xiyiUpdate = { version: '1.0.7', url: 'https://example.invalid' };
  const result = await r.checker.check();
  assert.equal(result.available, false);
  assert.equal(r.values.xiyiUpdate, undefined);
});
