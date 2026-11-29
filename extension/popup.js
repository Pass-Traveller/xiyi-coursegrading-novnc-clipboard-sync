'use strict';
const messages = {
  PAUSED: '当前标签页已暂停，点击下方按钮恢复。', READY: '已自动启用。回到实验桌面后开始同步。',
  FROM_CONTAINER: '已接收容器内的新复制内容。', TO_CONTAINER: '已将外部文本同步到容器剪贴板。',
  PASTED: '已同步文本并发送粘贴快捷键。', RETRY_PASTE: '内容变化过快或同步超时，请再按一次粘贴。',
  TOO_LONG: '内容超过 4096 字符，未发送。请缩短后重试。', UNSUPPORTED_TEXT: '含控制字符或无效字符，未发送。', NON_CHINESE_TEXT: '已同步；非中文字符：',
  DISCONNECTED: '远程桌面已断线，暂停同步。连接恢复后重新建立基线。', READ_ONLY: '当前远程桌面为只读，无法写入。',
  CLIPBOARD_DENIED: '无法访问系统剪贴板。请检查扩展权限后重新启用。',
  CLIPBOARD_UNAVAILABLE: '剪贴板服务不可用，请重新启用。', CONTEXT_LOST: '扩展连接已失效，请重新启用。',
  ADAPTER_UNAVAILABLE: '未找到兼容的实验桌面接口，请等待桌面加载完成后重试。',
  ADAPTER_FAILED: '平台剪贴板接口调用失败，已停止同步。', BRIDGE_TIMEOUT: '页面接口响应超时，已停止同步。',
  NOT_PLATFORM: '请在学校希翼的实验桌面页面使用。', SYNC_FAILED: '同步失败（SYNC_FAILED），请导出诊断日志。',
  BACKGROUND_UNAVAILABLE: '后台通信失败（BACKGROUND_UNAVAILABLE），请导出诊断日志。',
  OFFSCREEN_FAILED: '剪贴板服务启动失败，请重新启用。', ENABLE_FAILED: '启用失败，请在实验桌面加载完成后重试。',
  INVALID_TEXT: '剪贴板内容格式不受支持。', INACTIVE: '等待当前实验桌面获得焦点。', STALE_DOCUMENT: '页面已变化，请重新启用。'
};
const status = document.getElementById('status');
const toggle = document.getElementById('toggle');
const exportLog = document.getElementById('export-log');
const update = document.getElementById('update');
const updateText = document.getElementById('update-text');
const updateOpen = document.getElementById('update-open');
let tabId;
let enabled = false;
let eligible = false;
let busy = false;
function renderUpdate(info) {
  update.hidden = !info;
  if (info) updateText.textContent = `发现新版本 v${info.version}${info.name ? `：${info.name}` : ''}`;
  updateOpen.onclick = () => { if (info?.url) void chrome.tabs.create({ url: info.url }); };
}
async function refreshUpdate() {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'CHECK_UPDATE' });
    renderUpdate(response?.update?.available ? response.update : null);
  } catch { renderUpdate(null); }
}
function render(state) {
  enabled = Boolean(state.enabled);
  status.textContent = eligible ? (messages[state.code] || messages.SYNC_FAILED) + (state.detail || '') : messages.NOT_PLATFORM;
  status.dataset.level = state.level || 'info';
  toggle.disabled = !eligible || busy;
  exportLog.disabled = !eligible;
  toggle.textContent = enabled ? '暂停当前标签页同步' : '恢复当前实验页同步';
}
async function refresh() {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'POPUP_STATE', tabId });
    if (!response?.ok) throw new Error(response?.code);
    eligible = response.eligible;
    render(response.state);
  } catch { status.textContent = messages.CONTEXT_LOST; toggle.disabled = true; }
}
toggle.addEventListener('click', async () => {
  busy = true;
  toggle.disabled = true;
  status.textContent = enabled ? '正在暂停…' : '正在连接当前页面的剪贴板接口…';
  try {
    const response = await chrome.runtime.sendMessage({ type: enabled ? 'POPUP_DISABLE' : 'POPUP_ENABLE', tabId });
    if (!response?.ok) {
      status.textContent = messages[response?.code] || messages.ENABLE_FAILED;
      status.dataset.level = 'error';
      enabled = false;
      return;
    }
    render(response.state);
  } catch { status.textContent = messages.CONTEXT_LOST; }
  finally {
    busy = false;
    toggle.disabled = !eligible;
    toggle.textContent = enabled ? '暂停当前标签页同步' : '恢复当前实验页同步';
  }
});
exportLog.addEventListener('click', async () => {
  exportLog.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: 'POPUP_DIAGNOSTICS', tabId });
    if (!response?.ok) throw new Error('EXPORT_FAILED');
    const blob = new Blob([JSON.stringify(response.diagnostics, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `xiyi-clipboard-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch { status.textContent = '日志导出失败，请保持实验页打开后重试。'; status.dataset.level = 'error'; }
  finally { exportLog.disabled = !eligible; }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[`tab:${tabId}`] && !busy) void refresh();
});
void chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => { tabId = tabs[0]?.id; return refresh(); });
void refreshUpdate();
