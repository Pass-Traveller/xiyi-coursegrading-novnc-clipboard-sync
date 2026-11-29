const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { installBridge } = require('../extension/page-bridge.js');
const fs = require('node:fs');
const path = require('node:path');

function rig() {
  const dom = new JSDOM('<canvas id="noVNC_canvas" tabindex="0"></canvas><textarea id="clipboardText"></textarea><button id="clipboardBtn"></button>', { url: 'http://10.166.24.5/exp/doexpDeskDocker.jsp' });
  const w = dom.window;
  const canvas = w.document.querySelector('canvas');
  let remote = 'old';
  const keys = [];
  class RFB extends w.EventTarget {
    constructor(target) { super(); this._target = target; this._rfb_connection_state = 'connected'; this._viewOnly = false; }
    clipboardPasteFrom(text) { remote = text; }
    sendKey(keysym, code, down) { keys.push({ keysym, code, down }); }
  }
  const rfb = new RFB(canvas);
  rfb.addEventListener('clipboard', e => { w.document.querySelector('textarea').value = e.detail.text; });
  w.document.querySelector('button').onclick = () => rfb.clipboardPasteFrom(w.document.querySelector('textarea').value);
  w.document.hasFocus = () => true;
  canvas.focus();
  const bridge = installBridge(w, RFB, 'test-token');
  return { dom, w, canvas, rfb, RFB, bridge, keys, remote: () => remote };
}

test('hidden save handler transfers exact text without clicking or opening a modal', () => {
  const r = rig();
  let clicks = 0;
  r.w.document.querySelector('button').addEventListener('click', () => clicks++);
  assert.equal(r.bridge.apply({ text: 'SHOW TABLES;\n', revision: 0, paste: null }).ok, true);
  assert.equal(r.remote(), 'SHOW TABLES;\n');
  assert.equal(clicks, 0);
  assert.equal(r.w.document.activeElement, r.canvas);
  r.dom.window.close();
});

test('container event preserves the platform handler and increments the snapshot revision', () => {
  const r = rig();
  r.rfb.dispatchEvent(new r.w.CustomEvent('clipboard', { detail: { text: 'B' } }));
  assert.deepEqual(r.bridge.snapshot(), { text: 'B', revision: 1 });
  assert.equal(r.w.document.querySelector('textarea').value, 'B');
  assert.equal(r.bridge.apply({ text: 'stale A', revision: 0 }).code, 'STALE');
  assert.equal(r.remote(), 'old');
  r.dom.window.close();
});


test('Unicode is transferred through the RFB clipboard as UTF-8 bytes', () => {
  const r = rig();
  const text = '中文 + é 🙂';
  assert.equal(r.bridge.apply({ text, revision: 0, paste: null }).ok, true);
  const bytes = Uint8Array.from(Array.from(r.remote(), character => character.charCodeAt(0)));
  assert.equal(new TextDecoder().decode(bytes), text);
  r.dom.window.close();
});

test('a valid UTF-8 container clipboard event is decoded before synchronization', () => {
  const r = rig();
  const bytes = new TextEncoder().encode('容器中文 é 🙂');
  const wireText = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
  r.rfb.dispatchEvent(new r.w.CustomEvent('clipboard', { detail: { text: wireText } }));
  assert.deepEqual(r.bridge.snapshot(), { text: '容器中文 é 🙂', revision: 1 });
  r.dom.window.close();
});

test('paste replays the right shortcut after transfer and leaves no synthesized modifier pressed', () => {
  const r = rig();
  r.bridge.apply({ text: 'B', revision: 0, paste: 'ctrl-shift-v' });
  assert.deepEqual(r.keys, [
    { keysym: 65507, code: 'ControlLeft', down: true },
    { keysym: 65505, code: 'ShiftLeft', down: true },
    { keysym: 86, code: 'KeyV', down: true },
    { keysym: 86, code: 'KeyV', down: false },
    { keysym: 65505, code: 'ShiftLeft', down: false },
    { keysym: 65507, code: 'ControlLeft', down: false }
  ]);
  assert.equal(r.remote(), 'B');
  r.dom.window.close();
});

test('physical modifiers held before paste remain held until their real release', () => {
  const r = rig();
  r.rfb.sendKey(65507, 'ControlLeft', true);
  r.bridge.apply({ text: 'B', revision: 0, paste: 'ctrl-v' });
  assert.equal(r.keys.filter(x => x.code === 'ControlLeft').length, 1);
  r.rfb.sendKey(65507, 'ControlLeft', false);
  assert.equal(r.keys.at(-1).down, false);
  r.dom.window.close();
});

test('disconnected, unfocused, readonly, oversized and unsupported sends are rejected', () => {
  const r = rig();
  for (const text of ['\u0000', '\u001b', 'x'.repeat(4097) ]) assert.equal(r.bridge.apply({ text, revision: 0 }).ok, false);
  r.w.document.querySelector('textarea').focus();
  assert.equal(r.bridge.apply({ text: 'A', revision: 0 }).code, 'INACTIVE');
  r.canvas.focus();
  r.rfb._rfb_connection_state = 'disconnected';
  assert.equal(r.bridge.apply({ text: 'A', revision: 0 }).code, 'DISCONNECTED');
  r.rfb._rfb_connection_state = 'connected';
  r.rfb._viewOnly = true;
  assert.equal(r.bridge.apply({ text: 'A', revision: 0 }).code, 'READ_ONLY');
  assert.equal(r.remote(), 'old');
  r.dom.window.close();
});

test('other RFB instances are untouched and disposal restores existing methods', () => {
  const r = rig();
  const another = new r.RFB(r.w.document.createElement('canvas'));
  another.dispatchEvent(new r.w.CustomEvent('clipboard', { detail: { text: 'another' } }));
  assert.equal(r.bridge.snapshot().revision, 0);
  r.bridge.dispose();
  r.rfb.clipboardPasteFrom('manual');
  assert.equal(r.remote(), 'manual');
  assert.equal(r.bridge.apply({ text: 'extension', revision: 0 }).ok, false);
  r.dom.window.close();
});


test('reinjecting the page bridge replaces a stale bridge from an extension reload', async () => {
  const dom = new JSDOM('<canvas id="noVNC_canvas" tabindex="0"></canvas><textarea id="clipboardText"></textarea><button id="clipboardBtn"></button>', {
    url: 'http://10.166.24.5/exp/doexpDeskDocker.jsp', runScripts: 'outside-only'
  });
  const w = dom.window;
  const canvas = w.document.querySelector('canvas');
  let remote = 'old';
  class RFB extends w.EventTarget {
    constructor(target) { super(); this._target = target; this._rfb_connection_state = 'connected'; this._viewOnly = false; }
    clipboardPasteFrom(text) { remote = text; }
    sendKey() {}
  }
  const rfb = new RFB(canvas);
  w.document.querySelector('button').onclick = () => rfb.clipboardPasteFrom(w.document.querySelector('textarea').value);
  w.document.hasFocus = () => true;
  canvas.focus();
  const source = fs.readFileSync(path.join(__dirname, '../extension/page-bridge.js'), 'utf8');
  w.eval(source);
  const stale = w.__xiyiClipboardBridge;
  w.eval(source);
  assert.notEqual(w.__xiyiClipboardBridge, stale);
  dom.window.close();
});

test('messages with a wrong token or a foreign source do not transfer text', async () => {
  const r = rig();
  for (const [token, source] of [['wrong', r.w], ['test-token', null]]) {
    r.w.dispatchEvent(new r.w.MessageEvent('message', {
      origin: r.w.location.origin, source,
      data: { channel: 'xiyi-clipboard', side: 'content', token, type: 'APPLY', id: 1, payload: { text: 'bad', revision: 0 } }
    }));
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r.remote(), 'old');
  r.dom.window.close();
});
