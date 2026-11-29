(function (root) {
  'use strict';
  const { validateText } = typeof module !== 'undefined' && module.exports ? require('./sync-core.js') : root.XiyiSync;
  const { createDiagnostics, classifyError } = typeof module !== 'undefined' && module.exports ? require('./diagnostics.js') : root.XiyiDiagnostics;
  const CODES = new Set(['READY', 'PAUSED', 'FROM_CONTAINER', 'TO_CONTAINER', 'PASTED', 'RETRY_PASTE',
    'TOO_LONG', 'UNSUPPORTED_TEXT', 'NON_CHINESE_TEXT', 'INVALID_TEXT', 'CLIPBOARD_DENIED', 'CLIPBOARD_UNAVAILABLE',
    'OFFSCREEN_FAILED', 'SYNC_FAILED', 'ADAPTER_UNAVAILABLE', 'ADAPTER_FAILED', 'BRIDGE_TIMEOUT',
    'DISCONNECTED', 'READ_ONLY', 'CONTEXT_LOST', 'BACKGROUND_UNAVAILABLE', 'INACTIVE', 'STALE_DOCUMENT', 'NOT_PLATFORM', 'ENABLE_FAILED']);
  function isPlatformUrl(value) {
    try {
      const url = new URL(value);
      return url.origin === 'http://10.166.24.5' && url.pathname === '/exp/doexpDeskDocker.jsp';
    } catch { return false; }
  }
  function createBroker(api) {
    let tail = Promise.resolve();
    let creating = null;
    const diagnostics = createDiagnostics(api);
    const key = id => `tab:${id}`;
    const session = async id => (await api.storage.session.get(key(id)))[key(id)];
    async function badge(id, state) {
      try {
        await api.action.setBadgeText({ tabId: id, text: state.enabled ? (state.level === 'error' ? '!' : 'ON') : '' });
        await api.action.setBadgeBackgroundColor({ tabId: id, color: state.level === 'error' ? '#b42318' : '#18705b' });
      } catch { /* A closed tab needs no badge. */ }
    }
    async function save(id, state) { await api.storage.session.set({ [key(id)]: state }); await badge(id, state); }
    async function check(sender, token, foreground = false, trace = {}) {
      trace.stage = 'VALIDATE_SENDER';
      if (sender.id !== api.runtime.id || !Number.isInteger(sender.tab?.id) || sender.frameId !== 0 || !isPlatformUrl(sender.url)) throw new Error('STALE_DOCUMENT');
      trace.stage = 'SESSION_READ';
      const state = await session(sender.tab.id);
      trace.enabled = Boolean(state?.enabled);
      trace.documentMatch = state?.documentId === sender.documentId;
      if (!state?.enabled || state.token !== token || state.documentId !== sender.documentId) throw new Error('STALE_DOCUMENT');
      trace.stage = 'TAB_CHECK';
      const tab = await api.tabs.get(sender.tab.id);
      if (!isPlatformUrl(tab.url)) throw new Error('STALE_DOCUMENT');
      if (foreground) {
        trace.tabActive = Boolean(tab.active);
        if (!tab.active) throw new Error('INACTIVE');
        trace.stage = 'WINDOW_CHECK';
        trace.windowFocused = Boolean((await api.windows.get(tab.windowId)).focused);
        if (!trace.windowFocused) throw new Error('INACTIVE');
        trace.stage = 'DESKTOP_CHECK';
        const result = await api.scripting.executeScript({
          target: { tabId: tab.id, documentIds: [sender.documentId] }, world: 'ISOLATED',
          func: () => {
            const canvas = document.getElementById('noVNC_canvas');
            return Boolean(canvas && document.visibilityState !== 'hidden' && document.hasFocus() &&
              (document.activeElement === canvas || canvas.contains(document.activeElement)));
          }
        });
        trace.desktopFocused = result[0]?.result === true;
        if (!trace.desktopFocused) throw new Error('INACTIVE');
      }
      return state;
    }
    async function ensureOffscreen(trace) {
      trace.stage = 'OFFSCREEN_LOOKUP';
      const contexts = await api.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [api.runtime.getURL('offscreen.html')] });
      if (contexts.length) return;
      trace.stage = 'OFFSCREEN_CREATE';
      if (!creating) creating = api.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: '同步当前获得焦点的希翼实验桌面文本剪贴板，避免打开或聚焦其他窗口。' }).finally(() => { creating = null; });
      await creating;
    }
    async function clipboard(type, text, sender, token, trace) {
      await ensureOffscreen(trace);
      // Creating the hidden document can take long enough for the user to
      // switch windows. Revalidate immediately before touching the clipboard.
      await check(sender, token, true, trace);
      trace.stage = 'OFFSCREEN_IO';
      const result = await api.runtime.sendMessage({ target: 'offscreen', type, ...(type === 'CLIP_WRITE' ? { text } : {}) });
      if (!result?.ok) throw new Error(CODES.has(result?.code) ? result.code : 'CLIPBOARD_UNAVAILABLE');
      return result;
    }
    async function disable(id, manualPaused = true) {
      const state = await session(id);
      await save(id, { enabled: false, manualPaused, code: 'PAUSED', level: 'info' });
      await diagnostics.record({ tabId: id, event: manualPaused ? 'PAUSED' : 'RESET', stage: 'USER_ACTION', code: 'PAUSED', enabled: false, manualPaused });
      if (state?.documentId) {
        try { await api.tabs.sendMessage(id, { type: 'STOP' }, { documentId: state.documentId }); } catch { /* Page gone. */ }
        try {
          await api.scripting.executeScript({ target: { tabId: id, documentIds: [state.documentId] }, world: 'MAIN', func: () => globalThis.__xiyiClipboardBridge?.dispose() });
        } catch { /* Page gone. */ }
      }
      return { ok: true, state: await session(id) };
    }
    async function enable(id, expectedDocumentId, trace = {}) {
      trace.stage = 'TAB_CHECK';
      const tab = await api.tabs.get(id);
      if (!isPlatformUrl(tab.url)) throw new Error('NOT_PLATFORM');
      await disable(id, false);
      const token = crypto.randomUUID();
      trace.stage = 'ISOLATED_INJECT';
      const installed = await api.scripting.executeScript({ target: expectedDocumentId ? { tabId: id, documentIds: [expectedDocumentId] } : { tabId: id, frameIds: [0] }, world: 'ISOLATED', files: ['sync-core.js', 'content.js'] });
      const documentId = installed[0]?.documentId;
      if (!documentId) throw new Error('ENABLE_FAILED');
      const target = { tabId: id, documentIds: [documentId] };
      trace.stage = 'PAGE_INJECT';
      await api.scripting.executeScript({ target, world: 'MAIN', files: ['page-bridge.js'] });
      trace.stage = 'PAGE_INIT';
      const ready = await api.scripting.executeScript({ target, world: 'MAIN',
        func: async nonce => {
          try { return { ok: true, snapshot: await globalThis.__xiyiClipboardBridge.init(nonce) }; }
          catch { return { ok: false, code: 'ADAPTER_UNAVAILABLE' }; }
        }, args: [token] });
      if (!ready[0]?.result?.ok) throw new Error('ADAPTER_UNAVAILABLE');
      await save(id, { enabled: true, manualPaused: false, token, documentId, code: 'READY', level: 'info' });
      trace.stage = 'CONTENT_START';
      const response = await api.tabs.sendMessage(id, { type: 'START', token, snapshot: ready[0].result.snapshot }, { documentId });
      if (!response?.ok) { await disable(id, false); throw new Error('ENABLE_FAILED'); }
      await diagnostics.record({ tabId: id, event: 'ENABLED', stage: 'CONTENT_START', code: 'READY', enabled: true, manualPaused: false });
      return { ok: true, state: await session(id) };
    }
    async function autoEnable(id, documentId, force = false, trace = {}) {
      const state = await session(id);
      if (state?.manualPaused || (!force && state?.enabled && (!documentId || state.documentId === documentId))) return { ok: true, state };
      try { return await enable(id, documentId, trace); }
      catch (error) {
        await disable(id, false);
        throw error;
      }
    }
    async function dispatch(message, sender, trace) {
      if (!message || typeof message.type !== 'string') throw new Error('INVALID_TEXT');
      if (message.type === 'AUTO_ENABLE') {
        if (sender.id !== api.runtime.id || !Number.isInteger(sender.tab?.id) || sender.frameId !== 0 ||
            !sender.documentId || !isPlatformUrl(sender.url)) throw new Error('STALE_DOCUMENT');
        return autoEnable(sender.tab.id, sender.documentId, false, trace);
      }
      if (message.type.startsWith('POPUP_')) {
        if (sender.id !== api.runtime.id || sender.tab || sender.url !== api.runtime.getURL('popup.html') || !Number.isInteger(message.tabId)) throw new Error('STALE_DOCUMENT');
        if (message.type === 'POPUP_STATE') return { ok: true, eligible: isPlatformUrl((await api.tabs.get(message.tabId)).url), state: await session(message.tabId) || { enabled: false, code: 'PAUSED' } };
        if (message.type === 'POPUP_DIAGNOSTICS') return { ok: true, diagnostics: await diagnostics.export(message.tabId, await session(message.tabId)) };
        if (message.type === 'POPUP_DISABLE') return disable(message.tabId);
        if (message.type === 'POPUP_ENABLE') {
          try { return await enable(message.tabId, undefined, trace); }
          catch (error) {
            await disable(message.tabId, false);
            throw error;
          }
        }
        throw new Error('INVALID_TEXT');
      }
      const state = await check(sender, message.token, ['READ', 'WRITE', 'AUTHORIZE'].includes(message.type), trace);
      if (message.type === 'READ') {
        const result = await clipboard('CLIP_READ', undefined, sender, message.token, trace);
        await check(sender, message.token, true, trace);
        if (typeof result.text !== 'string') throw new Error('CLIPBOARD_UNAVAILABLE');
        return { ok: true, text: result.text };
      }
      if (message.type === 'WRITE') {
        trace.stage = 'CLIPBOARD_TEXT';
        const code = validateText(message.text);
        if (code) throw new Error(code);
        await clipboard('CLIP_WRITE', message.text, sender, message.token, trace);
        return { ok: true };
      }
      if (message.type === 'AUTHORIZE') return { ok: true };
      if (message.type === 'REPORT') {
        const code = CODES.has(message.code) ? message.code : 'SYNC_FAILED';
        const level = ['info', 'warning', 'error'].includes(message.level) ? message.level : 'info';
        // Only a short, non-ASCII character inventory may accompany the fixed status code.
        const detail = typeof message.detail === 'string' && /^[^\x00-\x7f]{1,32}$/u.test(message.detail) ? message.detail : undefined;
        // Persist only fixed status codes, never exception messages or clipboard text.
        await save(sender.tab.id, { ...state, code, level, detail });
        await diagnostics.record({ tabId: sender.tab.id, event: 'STATUS', operation: 'REPORT', stage: 'STATUS', code, level, enabled: state.enabled, manualPaused: Boolean(state.manualPaused) });
        return { ok: true };
      }
      throw new Error('INVALID_TEXT');
    }
    async function resume(id, trace = {}) {
      trace.stage = 'TAB_CHECK';
      const tab = await api.tabs.get(id);
      if (!isPlatformUrl(tab.url)) return { ok: true, state: await session(id) };
      return autoEnable(id, undefined, trace);
    }
    function handle(message, sender) {
      const trace = { stage: 'DISPATCH' };
      const work = tail.then(() => dispatch(message, sender, trace)).catch(async error => {
        const code = CODES.has(error.message) ? error.message : 'SYNC_FAILED';
        if (code !== 'INACTIVE') await diagnostics.record({ ...trace, tabId: sender.tab?.id ?? message?.tabId,
          event: 'ERROR', operation: message?.type, code, kind: classifyError(error) });
        return { ok: false, code };
      });
      tail = work.then(() => {});
      return work;
    }
    function queued(work, trace = {}) {
      const task = tail.then(work).catch(async error => {
        const code = CODES.has(error.message) ? error.message : 'SYNC_FAILED';
        await diagnostics.record({ ...trace, event: 'ERROR', code, kind: classifyError(error) });
        return { ok: false, code };
      });
      tail = task.then(() => {});
      return task;
    }
    return {
      handle,
      autoEnable: (id, force = false) => {
        const trace = { tabId: id, operation: 'AUTO_ENABLE', stage: 'DISPATCH' };
        return queued(() => autoEnable(id, undefined, force, trace), trace);
      },
      navigationComplete: (id) => {
        const trace = { tabId: id, operation: 'AUTO_ENABLE', stage: 'DISPATCH' };
        return queued(() => resume(id, trace), trace);
      },
      navigation: id => queued(async () => {
        const state = await session(id);
        // The school page can emit periodic loading events without replacing
        // its document. Re-authorizing that same document races in-flight
        // clipboard polls and falsely reports STALE_DOCUMENT, so preserve it.
        if (state?.enabled && state.documentId) {
          try {
            const probe = await api.scripting.executeScript({
              target: { tabId: id }, world: 'ISOLATED',
              func: () => globalThis.__xiyiClipboardContent?.context === chrome.runtime
            });
            if (probe[0]?.result === true && probe[0]?.documentId === state.documentId) {
              return { ok: true, state };
            }
          } catch { /* Treat an unavailable document as a real navigation. */ }
        }
        await save(id, { enabled: false, manualPaused: Boolean(state?.manualPaused), code: 'PAUSED', level: 'info' });
        await diagnostics.record({ tabId: id, event: 'NAVIGATION', stage: 'TAB_LOADING', code: 'PAUSED', enabled: Boolean(state?.enabled), manualPaused: Boolean(state?.manualPaused) });
      }),
      clear: id => queued(() => api.storage.session.remove(key(id)))
    };
  }
  const exported = { createBroker, isPlatformUrl };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  else root.XiyiBroker = exported;
})(globalThis);
