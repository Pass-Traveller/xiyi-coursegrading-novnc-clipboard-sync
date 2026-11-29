(function (root) {
  'use strict';
  const CHANNEL = 'xiyi-clipboard';
  function installBridge(win, RFB, token) {
    const doc = win.document;
    const canvas = doc.getElementById('noVNC_canvas');
    const field = doc.getElementById('clipboardText');
    const button = doc.getElementById('clipboardBtn');
    if (!canvas || !field || !button || typeof button.onclick !== 'function' ||
        !RFB?.prototype?.clipboardPasteFrom || !RFB.prototype.sendKey) throw new Error('ADAPTER_UNAVAILABLE');
    let enabled = true;
    let instance = null;
    let revision = 0;
    let text = field.value;
    let applying = false;
    let called = false;
    let pendingPaste = false;
    let pasteTimer = null;
    let suppressVUp = false;
    let suppressInsertUp = false;
    const pressed = new Set();
    const encodeRfbClipboard = text => Array.from(new TextEncoder().encode(text), byte => String.fromCharCode(byte)).join('');
    const decodeRfbClipboard = text => {
      if (!/[^\t\r\n\x20-\x7e]/.test(text)) return text;
      const bytes = Uint8Array.from(Array.from(text), character => character.charCodeAt(0));
      try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { return text; }
    };
    const proto = RFB.prototype;
    const original = { clipboardPasteFrom: proto.clipboardPasteFrom, sendKey: proto.sendKey, dispatchEvent: proto.dispatchEvent };
    const post = (type, payload) => win.postMessage({ channel: CHANNEL, side: 'page', token, type, ...payload }, win.location.origin);
    const owns = rfb => rfb?._target === canvas;
    const active = () => enabled && doc.visibilityState !== 'hidden' && doc.hasFocus() &&
      (doc.activeElement === canvas || canvas.contains(doc.activeElement));
    const snapshot = () => text.length > 4096 ? { text: '', revision, blocked: 'TOO_LONG' } : { text, revision };
    function connection(rfb) {
      if (!rfb || rfb._rfb_connection_state !== 'connected') throw new Error('DISCONNECTED');
      if (rfb._viewOnly) throw new Error('READ_ONLY');
    }
    function pasteShortcut(combo) {
      const modifiers = combo === 'shift-insert' ? [[65505, 'ShiftLeft']] :
        combo === 'ctrl-shift-v' ? [[65507, 'ControlLeft'], [65505, 'ShiftLeft']] : [[65507, 'ControlLeft']];
      const added = [];
      try {
        for (const [keysym, code] of modifiers) {
          const right = code.replace('Left', 'Right');
          if (!pressed.has(code) && !pressed.has(right)) {
            instance.sendKey(keysym, code, true);
            added.push([keysym, code]);
          }
        }
        const [keysym, code] = combo === 'shift-insert' ? [65379, 'Insert'] : [combo === 'ctrl-shift-v' ? 86 : 118, 'KeyV'];
        instance.sendKey(keysym, code, true);
        instance.sendKey(keysym, code, false);
      } finally {
        for (const [keysym, code] of added.reverse()) instance.sendKey(keysym, code, false);
      }
    }
    const wrappers = {
      clipboardPasteFrom(value) {
        if (enabled && owns(this)) {
          instance = this;
          if (applying) { connection(this); called = true; }
        }
        const outgoing = enabled && owns(this) ? encodeRfbClipboard(value) : value;
        return original.clipboardPasteFrom.call(this, outgoing);
      },
      sendKey(keysym, code, down) {
        if (enabled && owns(this)) {
          instance = this;
          if (down === true) pressed.add(code);
          else if (down === false) pressed.delete(code);
        }
        return original.sendKey.call(this, keysym, code, down);
      },
      dispatchEvent(event) {
        // Deliver to the school's handler first, exactly once.
        const result = original.dispatchEvent.call(this, event);
        if (enabled && owns(this)) {
          instance = this;
          if (event.type === 'clipboard' && typeof event.detail?.text === 'string') {
            text = decodeRfbClipboard(event.detail.text);
            field.value = text;
            revision++;
            // Never move unbounded data across the extension bridge.
            if (text.length <= 4096) post('REMOTE', { snapshot: snapshot() });
            else post('NOTICE', { code: 'TOO_LONG', revision });
          } else if (event.type === 'disconnect' || event.type === 'connect') {
            text = field.value;
            post('CONNECTION', { connected: event.type === 'connect', snapshot: snapshot() });
          }
        }
        return result;
      }
    };
    for (const name of Object.keys(wrappers)) proto[name] = wrappers[name];

    function apply(payload) {
      if (!active()) return { ok: false, code: 'INACTIVE' };
      if (typeof payload?.text !== 'string' || !Number.isSafeInteger(payload.revision)) return { ok: false, code: 'INVALID_TEXT' };
      if (payload.text.length > 4096) return { ok: false, code: 'TOO_LONG' };
      if (/\p{C}/u.test(payload.text.replace(/[\t\r\n]/g, ''))) return { ok: false, code: 'UNSUPPORTED_TEXT' };
      if (payload.paste && !['ctrl-v', 'ctrl-shift-v', 'shift-insert'].includes(payload.paste)) return { ok: false, code: 'INVALID_SHORTCUT' };
      if (payload.revision !== revision) return { ok: false, code: 'STALE', snapshot: snapshot() };
      const previous = field.value;
      try {
        // onclick closes over the existing module-private rfb. No synthetic click,
        // modal, focus change, or new RFB/WebSocket connection is necessary.
        called = false;
        applying = true;
        field.value = payload.text;
        if (typeof button.onclick !== 'function') throw new Error('ADAPTER_UNAVAILABLE');
        button.onclick.call(button);
        if (!called) throw new Error('ADAPTER_UNAVAILABLE');
        text = payload.text;
        if (payload.paste) { connection(instance); pasteShortcut(payload.paste); }
        return { ok: true };
      } catch (error) {
        field.value = previous;
        return { ok: false, code: ['DISCONNECTED', 'READ_ONLY', 'ADAPTER_UNAVAILABLE'].includes(error.message) ? error.message : 'ADAPTER_FAILED' };
      } finally {
        applying = false;
      }
    }
    function message(event) {
      const data = event.data;
      if (event.source !== win || event.origin !== win.location.origin || !data ||
          data.channel !== CHANNEL || data.side !== 'content' || data.token !== token) return;
      if (data.type === 'STOP') { dispose(); return; }
      if (data.type === 'PASTE_DONE') {
        pendingPaste = false;
        win.clearTimeout(pasteTimer);
        return;
      }
      if (data.type !== 'APPLY' || !Number.isSafeInteger(data.id)) return;
      post('RESULT', { id: data.id, result: apply(data.payload) });
    }
    function keydown(event) {
      if (!active() || !event.isTrusted || event.altKey || event.metaKey) return;
      const isV = event.ctrlKey && event.code === 'KeyV';
      const isInsert = !event.ctrlKey && event.shiftKey && event.code === 'Insert';
      if (!isV && !isInsert) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (isV) suppressVUp = true;
      else suppressInsertUp = true;
      if (pendingPaste || event.repeat) return;
      pendingPaste = true;
      pasteTimer = win.setTimeout(() => { pendingPaste = false; post('NOTICE', { code: 'RETRY_PASTE' }); }, 5000);
      post('PASTE_REQUEST', { combo: isInsert ? 'shift-insert' : event.shiftKey ? 'ctrl-shift-v' : 'ctrl-v' });
    }
    function keyup(event) {
      if ((event.code === 'KeyV' && suppressVUp) || (event.code === 'Insert' && suppressInsertUp)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.code === 'KeyV') suppressVUp = false;
        else suppressInsertUp = false;
      }
    }
    function dispose() {
      if (!enabled) return;
      enabled = false;
      win.clearTimeout(pasteTimer);
      win.removeEventListener('message', message);
      win.removeEventListener('keydown', keydown, true);
      win.removeEventListener('keyup', keyup, true);
      for (const name of Object.keys(wrappers)) if (proto[name] === wrappers[name]) proto[name] = original[name];
      instance = null;
      text = '';
      pressed.clear();
    }
    win.addEventListener('message', message);
    win.addEventListener('keydown', keydown, true);
    win.addEventListener('keyup', keyup, true);
    return { snapshot, apply, dispose };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { installBridge };
  else {
    // An extension reload leaves the previous MAIN-world object in place.
    // Dispose its hooks and replace it so stale validation logic cannot survive.
    root.__xiyiClipboardBridge?.dispose();
    let current = null;
    root.__xiyiClipboardBridge = {
      async init(token) {
        current?.dispose();
        // This exact URL is imported by the school's page; the module cache
        // returns the same constructor and does not run another connection.
        const moduleURL = new URL('/third/novnc/core/rfb.js', root.location.origin).href;
        const { default: RFB } = await import(moduleURL);
        current = installBridge(root, RFB, token);
        return current.snapshot();
      },
      dispose() { current?.dispose(); current = null; }
    };
  }
})(globalThis);
