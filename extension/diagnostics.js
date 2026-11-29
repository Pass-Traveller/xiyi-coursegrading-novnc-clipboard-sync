(function (root) {
  'use strict';
  const KEY = 'xiyi:diagnostics:v1';
  const EVENTS = new Set(['ERROR', 'STATUS', 'ENABLED', 'PAUSED', 'RESET', 'NAVIGATION', 'AUTO_SKIP']);
  const STAGES = new Set(['DISPATCH', 'VALIDATE_SENDER', 'SESSION_READ', 'TAB_CHECK', 'WINDOW_CHECK', 'DESKTOP_CHECK',
    'OFFSCREEN_LOOKUP', 'OFFSCREEN_CREATE', 'OFFSCREEN_IO', 'CLIPBOARD_TEXT', 'ISOLATED_INJECT', 'PAGE_INJECT',
    'PAGE_INIT', 'CONTENT_START', 'STATUS', 'USER_ACTION', 'TAB_LOADING']);
  const OPERATIONS = new Set(['READ', 'WRITE', 'AUTHORIZE', 'REPORT', 'AUTO_ENABLE', 'POPUP_ENABLE', 'POPUP_DISABLE', 'POPUP_STATE']);
  const CODES = new Set(['READY', 'PAUSED', 'FROM_CONTAINER', 'TO_CONTAINER', 'PASTED', 'RETRY_PASTE', 'TOO_LONG',
    'UNSUPPORTED_TEXT', 'NON_CHINESE_TEXT', 'INVALID_TEXT', 'CLIPBOARD_DENIED', 'CLIPBOARD_UNAVAILABLE', 'OFFSCREEN_FAILED', 'SYNC_FAILED',
    'ADAPTER_UNAVAILABLE', 'ADAPTER_FAILED', 'BRIDGE_TIMEOUT', 'DISCONNECTED', 'READ_ONLY', 'CONTEXT_LOST',
    'BACKGROUND_UNAVAILABLE', 'INACTIVE', 'STALE_DOCUMENT', 'NOT_PLATFORM', 'ENABLE_FAILED']);
  const KINDS = new Set(['MESSAGE_PORT_CLOSED', 'CONTEXT_INVALIDATED', 'TARGET_CLOSED', 'PERMISSION_DENIED', 'API_ERROR']);
  function classifyError(error) {
    const text = String(error?.message || '');
    if (/message port closed|receiving end does not exist|could not establish connection/i.test(text)) return 'MESSAGE_PORT_CLOSED';
    if (/context invalidated/i.test(text)) return 'CONTEXT_INVALIDATED';
    if (/no tab|no frame|frame.*removed|document.*removed|target.*closed/i.test(text)) return 'TARGET_CLOSED';
    if (/permission|notallowed|denied|cannot access/i.test(text)) return 'PERMISSION_DENIED';
    return 'API_ERROR';
  }
  function createDiagnostics(api) {
    async function record(input) {
      try {
        const event = { time: new Date().toISOString(), event: EVENTS.has(input.event) ? input.event : 'ERROR' };
        if (Number.isInteger(input.tabId)) event.tabId = input.tabId;
        if (OPERATIONS.has(input.operation)) event.operation = input.operation;
        if (STAGES.has(input.stage)) event.stage = input.stage;
        if (CODES.has(input.code)) event.code = input.code;
        if (KINDS.has(input.kind)) event.kind = input.kind;
        if (['info', 'warning', 'error'].includes(input.level)) event.level = input.level;
        for (const key of ['enabled', 'manualPaused', 'documentMatch', 'tabActive', 'windowFocused', 'desktopFocused']) {
          if (typeof input[key] === 'boolean') event[key] = input[key];
        }
        // A strict field/value allowlist deliberately excludes error.message,
        // clipboard contents, URLs, tokens and actual document identifiers.
        const saved = (await api.storage.session.get(KEY))[KEY];
        const events = Array.isArray(saved) ? saved.slice(-199) : [];
        events.push(event);
        await api.storage.session.set({ [KEY]: events });
      } catch { /* Diagnostic failures must not change clipboard behavior. */ }
    }
    async function exportLog(tabId, state = {}) {
      const saved = (await api.storage.session.get(KEY))[KEY];
      return {
        formatVersion: 1,
        extensionVersion: api.runtime?.getManifest?.().version || 'unknown',
        exportedAt: new Date().toISOString(),
        chromeMajor: typeof navigator !== 'undefined' ? navigator.userAgent.match(/Chrom(?:e|ium)\/(\d+)/)?.[1] || 'unknown' : 'unknown',
        state: { enabled: Boolean(state.enabled), manualPaused: Boolean(state.manualPaused),
          code: CODES.has(state.code) ? state.code : 'PAUSED', level: ['info', 'warning', 'error'].includes(state.level) ? state.level : 'info' },
        events: (Array.isArray(saved) ? saved : []).filter(event => event.tabId === tabId)
      };
    }
    return { record, export: exportLog };
  }
  const api = { createDiagnostics, classifyError };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.XiyiDiagnostics = api;
})(globalThis);
