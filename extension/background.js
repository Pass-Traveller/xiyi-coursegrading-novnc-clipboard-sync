'use strict';
importScripts('sync-core.js', 'diagnostics.js', 'broker.js', 'update-check.js');
const broker = XiyiBroker.createBroker(chrome);
const releaseChecker = XiyiUpdate.createReleaseChecker(chrome);
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target === 'offscreen') return false;
  if (message?.type === 'CHECK_UPDATE') {
    releaseChecker.check().then(update => respond({ ok: true, update }));
    return true;
  }
  if (message?.type === 'GET_UPDATE_STATUS') {
    releaseChecker.get().then(update => respond({ ok: true, update }));
    return true;
  }
  broker.handle(message, sender).then(respond);
  return true;
});
chrome.tabs.onRemoved.addListener(id => { void broker.clear(id); });
chrome.tabs.onUpdated.addListener((id, change) => {
  // Loading invalidates the old document's authorization. Completion restores
  // it automatically unless the user explicitly paused this tab.
  if (change.status === 'loading') {
    void broker.navigation(id);
    void chrome.action.setBadgeText({ tabId: id, text: '' }).catch(() => {});
  } else if (change.status === 'complete') {
    void broker.navigationComplete(id);
  }
});
async function detectExistingTabs(force = false) {
  const tabs = await chrome.tabs.query({ url: 'http://10.166.24.5/exp/doexpDeskDocker.jsp*' });
  for (const tab of tabs) if (Number.isInteger(tab.id)) void broker.autoEnable(tab.id, force);
}
// An extension reload invalidates old isolated contexts; replace those hooks
// even if a former session record still says enabled. Manual pause still wins.
function scheduleUpdateCheck() {
  chrome.alarms?.create('xiyi-update-check', { delayInMinutes: 1, periodInMinutes: 360 });
}
chrome.alarms?.onAlarm?.addListener(alarm => {
  if (alarm.name === 'xiyi-update-check') void releaseChecker.check();
});
chrome.runtime.onInstalled.addListener(() => {
  void detectExistingTabs(true);
  scheduleUpdateCheck();
  void releaseChecker.check();
});
chrome.runtime.onStartup.addListener(() => {
  void detectExistingTabs();
  scheduleUpdateCheck();
  void releaseChecker.check();
});
