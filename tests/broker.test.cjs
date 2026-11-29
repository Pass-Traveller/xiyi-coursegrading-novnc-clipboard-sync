const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBroker, isPlatformUrl } = require('../extension/broker.js');

function rig() {
  const data = { 'tab:7': { enabled: true, token: 'nonce', documentId: 'doc-1', code: 'READY' } };
  const state = { active: true, focused: true, desktopFocus: true, local: 'A', reads: 0, writes: 0, calls: [], url: 'http://10.166.24.5/exp/doexpDeskDocker.jsp', currentDocumentId: 'doc-1', contentInstalled: true };
  const chrome = {
    runtime: { id: 'test-id', getURL: p => 'chrome-extension://test-id/' + p,
      getContexts: async () => [{}], sendMessage: async m => {
        state.calls.push(m);
        if (m.type === 'CLIP_READ') { state.reads++; return { ok: true, text: state.local }; }
        if (m.type === 'CLIP_WRITE') { state.writes++; state.local = m.text; return { ok: true }; }
      } },
    storage: { session: {
      get: async key => ({ [key]: data[key] }), set: async value => Object.assign(data, value), remove: async key => { delete data[key]; }
    } },
    tabs: { get: async id => ({ id, url: state.url, active: state.active, windowId: 1 }),
      sendMessage: async (id, message) => { state.calls.push(message); return { ok: true }; } },
    windows: { get: async () => ({ focused: state.focused }) },
    scripting: { executeScript: async options => {
      if (options.func?.toString().includes('__xiyiClipboardContent')) return [{ result: state.contentInstalled, documentId: state.currentDocumentId }];
      return [{ result: options.args ? { ok: true, snapshot: { text: '', revision: 0 } } : state.desktopFocus, documentId: state.currentDocumentId }];
    } },
    offscreen: { createDocument: async () => {} },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} }
  };
  const sender = { id: 'test-id', tab: { id: 7 }, frameId: 0, documentId: 'doc-1', url: state.url };
  return { state, data, sender, chrome, broker: createBroker(chrome) };
}

test('only the exact school experiment endpoint is recognized', () => {
  assert.equal(isPlatformUrl('http://10.166.24.5/exp/doexpDeskDocker.jsp?assignID=1'), true);
  for (const url of ['http://10.166.24.5.evil.test/exp/doexpDeskDocker.jsp', 'https://10.166.24.5/exp/doexpDeskDocker.jsp', 'http://10.166.24.5/login/', 'file:///exp/doexpDeskDocker.jsp', null]) assert.equal(isPlatformUrl(url), false);
});

test('authorized active page can read and write through the clipboard broker', async () => {
  const r = rig();
  assert.deepEqual(await r.broker.handle({ type: 'READ', token: 'nonce' }, r.sender), { ok: true, text: 'A' });
  await r.broker.handle({ type: 'WRITE', token: 'nonce', text: 'B' }, r.sender);
  assert.equal(r.state.local, 'B');
});

test('background windows, tabs and non-desktop focus cannot access the clipboard', async () => {
  for (const flag of ['active', 'focused', 'desktopFocus']) {
    const r = rig();
    r.state[flag] = false;
    assert.equal((await r.broker.handle({ type: 'WRITE', token: 'nonce', text: 'bad' }, r.sender)).ok, false);
    assert.equal((await r.broker.handle({ type: 'READ', token: 'nonce' }, r.sender)).ok, false);
    assert.equal(r.state.local, 'A');
    assert.equal(r.state.reads, 0);
    assert.equal(r.state.writes, 0);
  }
});

test('disabled tabs, stale documents and forged origins never receive clipboard data', async () => {
  for (const patch of [{ token: 'bad' }, { documentId: 'new-doc' }, { frameId: 1 }, { url: 'https://evil.test/' }, { id: 'other-extension' }]) {
    const r = rig();
    const message = { type: 'READ', token: patch.token || 'nonce' };
    const sender = { ...r.sender, ...patch };
    assert.equal((await r.broker.handle(message, sender)).ok, false);
    assert.equal(r.state.reads, 0);
  }
  const r = rig();
  r.data['tab:7'].enabled = false;
  assert.equal((await r.broker.handle({ type: 'READ', token: 'nonce' }, r.sender)).ok, false);
});


test('a loading status from the same document does not invalidate or reinject synchronization', async () => {
  const r = rig();
  await r.broker.navigation(7);
  assert.equal(r.data['tab:7'].enabled, true);
  assert.equal(r.data['tab:7'].token, 'nonce');
  assert.deepEqual(await r.broker.handle({ type: 'READ', token: 'nonce' }, r.sender), { ok: true, text: 'A' });
});

test('a navigation invalidates permission even if an old content script sends a request', async () => {
  const r = rig();
  r.state.currentDocumentId = 'doc-2';
  r.state.url = 'http://10.166.24.5/login/';
  assert.equal((await r.broker.handle({ type: 'READ', token: 'nonce' }, r.sender)).ok, false);
  assert.equal(r.state.reads, 0);
});

test('writes reject unsupported text before touching the system clipboard', async () => {
  const r = rig();
  for (const text of ['\u0000', '\u001b', 'x'.repeat(4097) ]) assert.equal((await r.broker.handle({ type: 'WRITE', token: 'nonce', text }, r.sender)).ok, false);
  assert.equal(r.state.writes, 0);
});

test('status persistence excludes clipboard content and only accepts known codes', async () => {
  const r = rig();
  await r.broker.handle({ type: 'REPORT', token: 'nonce', code: 'FROM_CONTAINER', level: 'info', text: 'SECRET' }, r.sender);
  assert.equal(r.data['tab:7'].code, 'FROM_CONTAINER');
  assert.equal(JSON.stringify(r.data).includes('SECRET'), false);
  await r.broker.handle({ type: 'REPORT', token: 'nonce', code: 'SECRET', level: 'error' }, r.sender);
  assert.equal(JSON.stringify(r.data).includes('SECRET'), false);
});


test('status details are replaced when a later status has no character inventory', async () => {
  const r = rig();
  await r.broker.handle({ type: 'REPORT', token: 'nonce', code: 'PASTED', level: 'info', detail: 'é🙂' }, r.sender);
  assert.equal(r.data['tab:7'].detail, 'é🙂');
  await r.broker.handle({ type: 'REPORT', token: 'nonce', code: 'PASTED', level: 'info' }, r.sender);
  assert.equal(r.data['tab:7'].detail, undefined);
  assert.equal(JSON.stringify(r.data).includes('é🙂'), false);
});

test('switching tabs while the offscreen service starts cancels clipboard access', async () => {
  for (const type of ['READ', 'WRITE']) {
    const r = rig();
    let resume;
    r.chrome.runtime.getContexts = () => new Promise(resolve => { resume = resolve; });
    const request = r.broker.handle({ type, token: 'nonce', text: 'must-not-write' }, r.sender);
    await new Promise(resolve => setImmediate(resolve));
    r.state.active = false;
    resume([{}]);
    assert.equal((await request).code, 'INACTIVE');
    assert.equal(r.state.local, 'A');
    assert.equal(r.state.reads, 0);
    assert.equal(r.state.writes, 0);
  }
});

test('platform detection automatically enables a new experiment document without a popup command', async () => {
  const r = rig();
  delete r.data['tab:7'];
  const result = await r.broker.handle({ type: 'AUTO_ENABLE' }, r.sender);
  assert.equal(result.ok, true);
  assert.equal(r.data['tab:7'].enabled, true);
  assert.equal(r.state.calls.filter(x => x.type === 'START').length, 1);
  // A repeated detection does not wrap the same page twice.
  await r.broker.handle({ type: 'AUTO_ENABLE' }, r.sender);
  assert.equal(r.state.calls.filter(x => x.type === 'START').length, 1);
});


test('navigation completion automatically restores synchronization unless manually paused', async () => {
  const r = rig();
  await r.broker.autoEnable(7, true);
  r.state.currentDocumentId = 'doc-2';
  await r.broker.navigation(7);
  assert.equal(r.data['tab:7'].enabled, false);
  assert.equal(r.data['tab:7'].manualPaused, false);
  await r.broker.navigationComplete(7);
  assert.equal(r.data['tab:7'].enabled, true);
  assert.equal(r.data['tab:7'].code, 'READY');

  await r.broker.handle({ type: 'POPUP_DISABLE', tabId: 7 }, { id: 'test-id', url: r.chrome.runtime.getURL('popup.html') });
  await r.broker.navigation(7);
  await r.broker.navigationComplete(7);
  assert.equal(r.data['tab:7'].enabled, false);
  assert.equal(r.data['tab:7'].manualPaused, true);
});

test('manual pause survives navigation and automatic detection until explicit reenable', async () => {
  const r = rig();
  const popup = { id: 'test-id', url: r.chrome.runtime.getURL('popup.html') };
  await r.broker.handle({ type: 'POPUP_DISABLE', tabId: 7 }, popup);
  await r.broker.navigation(7);
  await r.broker.handle({ type: 'AUTO_ENABLE' }, r.sender);
  assert.equal(r.data['tab:7'].enabled, false);
  assert.equal(r.state.calls.filter(x => x.type === 'START').length, 0);
  assert.equal((await r.broker.handle({ type: 'POPUP_ENABLE', tabId: 7 }, popup)).ok, true);
  assert.equal(r.data['tab:7'].enabled, true);
});

test('extension update reattaches enabled pages while preserving an intentional pause', async () => {
  const r = rig();
  assert.equal((await r.broker.autoEnable(7, true)).ok, true);
  assert.equal(r.state.calls.filter(x => x.type === 'START').length, 1);
  r.data['tab:7'].manualPaused = true;
  r.data['tab:7'].enabled = false;
  await r.broker.autoEnable(7, true);
  assert.equal(r.state.calls.filter(x => x.type === 'START').length, 1);
});

test('a clipboard API failure can be exported with its original stage instead of only a generic pause', async () => {
  const r = rig();
  r.chrome.runtime.sendMessage = async () => { throw new Error('The message port closed before a response was received.'); };
  assert.equal((await r.broker.handle({ type: 'READ', token: 'nonce' }, r.sender)).ok, false);
  const result = await r.broker.handle({ type: 'POPUP_DIAGNOSTICS', tabId: 7 }, { id: 'test-id', url: r.chrome.runtime.getURL('popup.html') });
  assert.equal(result.ok, true);
  assert.equal(result.diagnostics.events.at(-1).stage, 'OFFSCREEN_IO');
  assert.equal(result.diagnostics.events.at(-1).kind, 'MESSAGE_PORT_CLOSED');
  assert.equal(JSON.stringify(result).includes('nonce'), false);
});
