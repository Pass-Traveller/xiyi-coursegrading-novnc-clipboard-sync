const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { createBroker } = require('../extension/broker.js');
const { installBridge } = require('../extension/page-bridge.js');

async function until(predicate) {
  const deadline = Date.now() + 2500;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Integration condition did not become true');
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}
function environment() {
  const url = 'http://10.166.24.5/exp/doexpDeskDocker.jsp';
  const dom = new JSDOM('<canvas id="noVNC_canvas" tabindex="0"></canvas><textarea id="clipboardText"></textarea><button id="clipboardBtn"></button>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const off = new JSDOM('<textarea id="clipboard"></textarea>', { url: 'https://extension.invalid/', runScripts: 'outside-only' });
  const w = dom.window;
  const doc = w.document;
  const canvas = doc.querySelector('canvas');
  const state = { local: 'outside-A', remote: 'inside-old', clipboardReads: 0, clipboardWrites: 0, active: true, focused: true, allowClipboard: true, keys: [] };
  let contentListener, offscreenListener, bridge;
  const storage = {};
  const extensionURL = p => `chrome-extension://test/${p}`;
  const sender = { id: 'test', tab: { id: 7 }, frameId: 0, documentId: 'doc-1', url };
  const popupSender = { id: 'test', url: extensionURL('popup.html') };
  const readScript = name => fs.readFileSync(path.join(__dirname, '../extension', name), 'utf8');
  class RFB extends w.EventTarget {
    constructor() { super(); this._target = canvas; this._rfb_connection_state = 'connected'; }
    clipboardPasteFrom(text) { state.remote = text; }
    sendKey(keysym, code, down) { state.keys.push({ code, down }); }
  }
  const rfb = new RFB();
  rfb.addEventListener('clipboard', event => { doc.querySelector('textarea').value = event.detail.text; });
  doc.querySelector('button').onclick = () => rfb.clipboardPasteFrom(doc.querySelector('textarea').value);
  doc.hasFocus = () => state.focused;
  canvas.focus();
  w.postMessage = data => setImmediate(() => {
    if (!w.document) return;
    w.dispatchEvent(new w.MessageEvent('message', { data, source: w, origin: 'http://10.166.24.5' }));
  });
  const api = {
    runtime: { id: 'test', getURL: extensionURL, getContexts: async () => [{}],
      sendMessage: message => new Promise(resolve => offscreenListener(message, { id: 'test' }, resolve)) },
    storage: { session: { get: async key => ({ [key]: storage[key] }), set: async data => Object.assign(storage, data), remove: async key => { delete storage[key]; } } },
    tabs: {
      get: async id => ({ id, url, windowId: 1, active: state.active }),
      sendMessage: (id, message) => new Promise(resolve => contentListener(message, { id: 'test' }, resolve))
    },
    windows: { get: async () => ({ focused: state.focused }) },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    offscreen: { createDocument: async () => {} },
    scripting: { executeScript: async options => {
      if (options.files) {
        for (const file of options.files) {
          w.eval(readScript(file));
          if (file === 'page-bridge.js') w.__xiyiClipboardBridge = {
            init: async token => { bridge?.dispose(); bridge = installBridge(w, RFB, token); return bridge.snapshot(); },
            dispose: () => bridge?.dispose()
          };
        }
        return [{ documentId: 'doc-1' }];
      }
      const result = await w.eval(`(${options.func.toString()})(...${JSON.stringify(options.args || [])})`);
      return [{ documentId: 'doc-1', result }];
    } }
  };
  const broker = createBroker(api);
  w.chrome = { runtime: { id: 'test', sendMessage: message => broker.handle(message, sender), onMessage: { addListener: listener => { contentListener = listener; } } } };
  off.window.chrome = { runtime: { id: 'test', onMessage: { addListener: listener => { offscreenListener = listener; } } } };
  off.window.document.execCommand = command => {
    if (!state.allowClipboard) return false;
    const buffer = off.window.document.querySelector('textarea');
    if (command === 'paste') { state.clipboardReads++; buffer.value = state.local; }
    if (command === 'copy') { state.clipboardWrites++; state.local = buffer.value; }
    return true;
  };
  off.window.eval(readScript('sync-core.js'));
  off.window.eval(readScript('offscreen.js'));
  return {
    state, storage, w, doc, rfb,
    enable: () => broker.handle({ type: 'POPUP_ENABLE', tabId: 7 }, popupSender),
    disable: () => broker.handle({ type: 'POPUP_DISABLE', tabId: 7 }, popupSender),
    remoteCopy: text => rfb.dispatchEvent(new w.CustomEvent('clipboard', { detail: { text } })),
    paste: combo => w.postMessage({ channel: 'xiyi-clipboard', side: 'page', token: storage['tab:7'].token, type: 'PASTE_REQUEST', combo }),
    close: () => { bridge?.dispose(); dom.window.close(); off.window.close(); }
  };
}

test('full content → broker → offscreen and page flow synchronizes A, B and C', async () => {
  const r = environment();
  try {
    assert.equal((await r.enable()).ok, true);
    await until(() => r.state.clipboardReads > 0);
    assert.equal(r.state.remote, 'inside-old');
    r.state.local = 'A';
    await until(() => r.state.remote === 'A');
    r.remoteCopy('B');
    await until(() => r.state.local === 'B');
    r.paste('ctrl-shift-v');
    await until(() => r.state.keys.some(key => key.code === 'KeyV' && !key.down));
    assert.equal(r.state.remote, 'B');
    r.state.local = 'C';
    await until(() => r.state.remote === 'C');
    assert.equal(JSON.stringify(r.storage).includes('inside-old'), false);
  } finally { r.close(); }
});

test('pause and reenable clean up old hooks without duplicate remote writes', async () => {
  const r = environment();
  try {
    await r.enable();
    await until(() => r.state.clipboardReads > 0);
    await r.disable();
    const reads = r.state.clipboardReads;
    r.remoteCopy('paused-B');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(r.state.local, 'outside-A');
    assert.equal(r.state.clipboardReads, reads);
    assert.equal((await r.enable()).ok, true);
    r.remoteCopy('resumed-C');
    await until(() => r.state.local === 'resumed-C');
    assert.equal(r.state.clipboardWrites, 1);
  } finally { r.close(); }
});

test('background copies never write globally; a later outside copy wins on return', async () => {
  const r = environment();
  try {
    await r.enable();
    await until(() => r.state.clipboardReads > 0);
    r.state.active = false;
    r.state.focused = false;
    r.remoteCopy('background-B');
    r.state.local = 'external-C';
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(r.state.clipboardWrites, 0);
    r.state.active = true;
    r.state.focused = true;
    await until(() => r.state.remote === 'external-C');
  } finally { r.close(); }
});


test('a stale in-flight poll cannot mark the replacement session as failed', async () => {
  const r = environment();
  let originalSendMessage;
  try {
    await r.enable();
    await until(() => r.state.clipboardReads > 0);
    originalSendMessage = r.w.chrome.runtime.sendMessage;
    let releaseRead;
    const readStarted = new Promise(resolve => {
      r.w.chrome.runtime.sendMessage = message => {
        if (message.type !== 'READ') return originalSendMessage(message);
        resolve();
        return new Promise(resolveRead => { releaseRead = () => resolveRead(originalSendMessage(message)); });
      };
    });
    r.state.local = 'replacement-session';
    await readStarted;
    const replacement = r.enable();
    await replacement;
    releaseRead();
    r.w.chrome.runtime.sendMessage = originalSendMessage;
    r.state.local = 'after-replacement';
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.storage['tab:7'].code, 'READY');
    assert.equal(r.storage['tab:7'].level, 'info');
  } finally {
    r.w.chrome.runtime.sendMessage = originalSendMessage;
    r.close();
  }
});

test('denied clipboard permission stops polling and restores the manual handler', async () => {
  const r = environment();
  try {
    r.state.allowClipboard = false;
    await r.enable();
    await until(() => r.storage['tab:7']?.code === 'CLIPBOARD_DENIED');
    const reads = r.state.clipboardReads;
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(r.state.clipboardReads, reads);
    r.doc.querySelector('textarea').value = 'manual';
    r.doc.querySelector('button').onclick();
    assert.equal(r.state.remote, 'manual');
  } finally { r.close(); }
});


test('Unicode paste reaches the container and warns which non-Chinese characters were sent', async () => {
  const r = environment();
  try {
    await r.enable();
    await until(() => r.state.clipboardReads > 0);
    r.state.local = 'SELECT 姓名 FROM 学生; -- é 🙂';
    r.paste('ctrl-shift-v');
    await until(() => r.state.keys.some(key => key.code === 'KeyV' && !key.down));
    const bytes = Uint8Array.from(Array.from(r.state.remote, character => character.charCodeAt(0)));
    assert.equal(new TextDecoder().decode(bytes), 'SELECT 姓名 FROM 学生; -- é 🙂');
    await until(() => r.doc.getElementById('__xiyi_clipboard_notice')?.textContent.includes('é🙂'));
    assert.equal(r.doc.getElementById('__xiyi_clipboard_notice').textContent.includes('SELECT 姓名'), false);
  } finally { r.close(); }
});

test('a warning appears as a short single-line toast without clipboard content', async () => {
  const r = environment();
  try {
    await r.enable();
    await until(() => r.state.clipboardReads > 0);
    r.state.local = '中文 é 🙂';
    await until(() => r.doc.getElementById('__xiyi_clipboard_notice')?.textContent.includes('é🙂'));
    const toast = r.doc.getElementById('__xiyi_clipboard_notice');
    assert.equal(toast.textContent.includes('中文 '), false);
    assert.equal(toast.style.whiteSpace, 'nowrap');
    await until(() => !r.doc.getElementById('__xiyi_clipboard_notice'));
  } finally { r.close(); }
});
