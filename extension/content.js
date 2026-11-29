(function () {
  'use strict';
  if (globalThis.__xiyiClipboardContent?.context === chrome.runtime) return;
  globalThis.__xiyiClipboardContent = { context: chrome.runtime };
  const CHANNEL = 'xiyi-clipboard';
  let token = null;
  let selected = false;
  let controller = null;
  let timer = null;
  let nextId = 0;
  let sessionEpoch = 0;
  let pasteBusy = false;
  let noticeTimer = null;
  const requests = new Map();
  function notice(code, level = 'info', detail = '') {
    const labels = {
      READY: '希翼剪贴板同步已开启', PASTED: '已同步并发送粘贴',
      TOO_LONG: '文本超过 4096 字符，未发送',
      UNSUPPORTED_TEXT: '含控制字符或无效字符，未发送', NON_CHINESE_TEXT: '已同步；非中文字符：',
      CLIPBOARD_DENIED: '无法读取剪贴板，请检查扩展权限', RETRY_PASTE: '同步未完成，请再按一次粘贴',
      DISCONNECTED: '实验桌面已断线，暂停同步', READ_ONLY: '实验桌面为只读，无法粘贴'
    };
    document.getElementById('__xiyi_clipboard_notice')?.remove();
    clearTimeout(noticeTimer);
    const element = document.createElement('div');
    element.id = '__xiyi_clipboard_notice';
    element.setAttribute('role', 'status');
    element.setAttribute('aria-live', 'polite');
    const errorLabels = {
      SYNC_FAILED: '同步失败（SYNC_FAILED），请导出诊断日志',
      CONTEXT_LOST: '扩展连接失效（CONTEXT_LOST），请导出诊断日志',
      BACKGROUND_UNAVAILABLE: '后台通信失败（BACKGROUND_UNAVAILABLE），请导出诊断日志',
      STALE_DOCUMENT: '页面授权失效（STALE_DOCUMENT），请导出诊断日志',
      BRIDGE_TIMEOUT: '页面接口超时（BRIDGE_TIMEOUT），请导出诊断日志',
      CLIPBOARD_UNAVAILABLE: '剪贴板服务不可用，请导出诊断日志',
      ADAPTER_FAILED: '平台接口调用失败，请导出诊断日志'
    };
    let label = labels[code] || errorLabels[code] || '剪贴板同步失败，请在扩展图标中查看状态';
    if ((code === 'PASTED' || code === 'NON_CHINESE_TEXT') && typeof detail === 'string' && detail) label += detail.slice(0, 32);
    element.textContent = label;
    element.style.cssText = 'position:fixed!important;right:20px!important;bottom:20px!important;z-index:2147483647!important;pointer-events:none!important;max-width:calc(100vw - 40px)!important;padding:8px 14px!important;border-radius:6px!important;font:13px/1.5 system-ui,sans-serif!important;color:#fff!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;box-shadow:0 2px 10px #0003!important;';
    element.style.background = level === 'info' ? '#245b4d' : '#8b361d';
    document.documentElement.append(element);
    noticeTimer = setTimeout(() => element.remove(), 1800);
  }
  function active() {
    const canvas = document.getElementById('noVNC_canvas');
    return Boolean(selected && canvas && document.visibilityState !== 'hidden' && document.hasFocus() &&
      (document.activeElement === canvas || canvas.contains(document.activeElement)));
  }
  const post = (type, payload = {}) => window.postMessage({ channel: CHANNEL, side: 'content', token, type, ...payload }, location.origin);
  async function background(type, extras = {}) {
    let response;
    try {
      response = await chrome.runtime.sendMessage({ type, token, ...extras });
    } catch (error) {
      throw new Error(!chrome.runtime.id || /context invalidated/i.test(error.message) ? 'CONTEXT_LOST' : 'BACKGROUND_UNAVAILABLE');
    }
    if (!response?.ok) throw new Error(['INACTIVE', 'STALE_DOCUMENT', 'CLIPBOARD_DENIED', 'CLIPBOARD_UNAVAILABLE',
      'TOO_LONG', 'OFFSCREEN_FAILED', 'SYNC_FAILED', 'ADAPTER_FAILED', 'ADAPTER_UNAVAILABLE', 'BRIDGE_TIMEOUT',
      'DISCONNECTED', 'READ_ONLY', 'CONTEXT_LOST', 'BACKGROUND_UNAVAILABLE'].includes(response?.code) ? response.code : 'SYNC_FAILED');
    return response;
  }
  function apply(payload) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timeout = setTimeout(() => { requests.delete(id); reject(new Error('BRIDGE_TIMEOUT')); }, 4000);
      requests.set(id, { resolve, reject, timeout });
      post('APPLY', { id, payload });
    });
  }
  function report(status) {
    void background('REPORT', status).catch(() => {});
    if (status.level === 'warning' || status.level === 'error' || status.code === 'PASTED') notice(status.code, status.level, status.detail);
    if (status.level === 'error' && status.code !== 'DISCONNECTED') {
      // Stop interception if synchronization has stopped, so the school's
      // manual clipboard and native keyboard flow remain available.
      selected = false;
      clearInterval(timer);
      post('STOP');
    }
  }
  function start(snapshot) {
    controller?.stop();
    // A replacement START can arrive while an old clipboard poll is still in
    // flight. Give each controller an epoch so its late errors cannot stop or
    // contaminate the newer session.
    const epoch = ++sessionEpoch;
    const sessionActive = () => epoch === sessionEpoch && active();
    controller = new XiyiSync.SyncController({
      isActive: sessionActive,
      readLocal: async () => (await background('READ')).text,
      writeLocal: async text => { await background('WRITE', { text }); },
      sendRemote: async payload => { await background('AUTHORIZE'); if (!sessionActive()) return { ok: false, code: 'INACTIVE' }; return apply(payload); },
      status: status => { if (epoch === sessionEpoch) report(status); }
    });
    controller.start(snapshot);
    clearInterval(timer);
    timer = setInterval(() => { if (!pasteBusy) void controller?.tick(); }, 250);
  }
  function stop() {
    selected = false;
    controller?.stop();
    controller = null;
    clearInterval(timer);
    timer = null;
    post('STOP');
    for (const request of requests.values()) { clearTimeout(request.timeout); request.reject(new Error('CONTEXT_LOST')); }
    requests.clear();
    token = null;
  }
  window.addEventListener('message', event => {
    const data = event.data;
    if (!selected || event.source !== window || event.origin !== location.origin || data?.channel !== CHANNEL || data.side !== 'page' || data.token !== token) return;
    if (data.type === 'RESULT' && Number.isSafeInteger(data.id)) {
      const request = requests.get(data.id);
      if (request) { clearTimeout(request.timeout); requests.delete(data.id); request.resolve(data.result); }
    } else if (data.type === 'REMOTE' && typeof data.snapshot?.text === 'string' && data.snapshot.text.length <= 4096) {
      void controller?.receiveRemote(data.snapshot.text, data.snapshot.revision);
    } else if (data.type === 'PASTE_REQUEST' && ['ctrl-v', 'ctrl-shift-v', 'shift-insert'].includes(data.combo)) {
      if (!active() || pasteBusy) { post('PASTE_DONE'); return; }
      pasteBusy = true;
      void controller?.tick({ paste: data.combo }).finally(() => { pasteBusy = false; post('PASTE_DONE'); });
    } else if (data.type === 'CONNECTION') {
      if (data.connected && data.snapshot && typeof data.snapshot.text === 'string') {
        start(data.snapshot);
        report({ code: 'READY', level: 'info' });
      } else {
        controller?.stop();
        report({ code: 'DISCONNECTED', level: 'warning' });
      }
    } else if (data.type === 'NOTICE' && ['TOO_LONG', 'RETRY_PASTE'].includes(data.code)) {
      if (data.code === 'TOO_LONG') controller?.blockRemote(data.revision, 'TOO_LONG');
      report({ code: data.code, level: 'warning' });
    }
  });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    if (message.type === 'START' && typeof message.token === 'string' && typeof message.snapshot?.text === 'string') {
      stop();
      token = message.token;
      selected = true;
      start(message.snapshot);
      notice('READY');
      respond({ ok: true });
    } else if (message.type === 'STOP') { stop(); respond({ ok: true }); }
    return false;
  });
  window.addEventListener('pagehide', stop);
})();
