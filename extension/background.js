'use strict';
importScripts('sync-core.js', 'diagnostics.js', 'broker.js');
const broker = XiyiBroker.createBroker(chrome);
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target === 'offscreen') return false;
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
chrome.runtime.onInstalled.addListener(() => { void detectExistingTabs(true); });
chrome.runtime.onStartup.addListener(() => { void detectExistingTabs(); });
