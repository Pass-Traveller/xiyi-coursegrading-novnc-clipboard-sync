(function () {
  'use strict';
  if (location.origin !== 'http://10.166.24.5' || location.pathname !== '/exp/doexpDeskDocker.jsp') return;
  let attempts = 0;
  async function detect() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'AUTO_ENABLE' });
      if (!response?.ok && ['ADAPTER_UNAVAILABLE', 'ENABLE_FAILED'].includes(response?.code) && ++attempts < 10) setTimeout(detect, 500);
    } catch { /* An extension update invalidates this document's old script. */ }
  }
  void detect();
})();
