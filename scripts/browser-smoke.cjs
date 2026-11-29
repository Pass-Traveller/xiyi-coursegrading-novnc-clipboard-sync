// Automated regression in a separate headless Chrome for Testing profile.
// It never attaches to the user's Chrome. All school requests are fulfilled
// from fixtures and OS clipboard IO is replaced with an in-memory test boundary.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const extension = path.join(root, 'extension');
const artifacts = path.join(root, '.test-artifacts');
fs.mkdirSync(artifacts, { recursive: true });
const profile = fs.mkdtempSync(path.join(artifacts, 'chrome-'));
const fixture = name => fs.readFileSync(path.join(root, 'tests/fixtures', name), 'utf8');
(async () => {
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  try {
    await context.route('http://10.166.24.5/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/exp/doexpDeskDocker.jsp') return route.fulfill({ contentType: 'text/html', body: fixture('desktop.html') });
      if (url.pathname === '/third/novnc/core/rfb.js') return route.fulfill({ contentType: 'application/javascript', body: fixture('rfb.mjs') });
      if (url.pathname === '/heartbeat.html') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Frame fixture</title>' });
      return route.abort();
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    console.log('Chrome for Testing extension worker loaded.');
    await worker.evaluate(() => {
      globalThis.testClipboard = { text: 'outside-old', reads: 0, writes: 0 };
      const original = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (message, ...args) => {
        if (message.target !== 'offscreen') return original(message, ...args);
        if (message.type === 'CLIP_READ' && testClipboard.failNextRead) {
          testClipboard.failNextRead = false;
          return Promise.reject(new Error('The message port closed before a response was received.'));
        }
        if (message.type === 'CLIP_READ') { testClipboard.reads++; return Promise.resolve({ ok: true, text: testClipboard.text }); }
        if (message.type === 'CLIP_WRITE') { testClipboard.writes++; testClipboard.text = message.text; return Promise.resolve({ ok: true }); }
      };
    });
    const page = await context.newPage();
    await page.goto('http://10.166.24.5/exp/doexpDeskDocker.jsp?fixture=1');
    await page.waitForFunction(() => globalThis.fixture?.ready);
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'http://10.166.24.5/exp/*' }))[0].id);
    // The declarative detector must activate this new page by itself.
    let enabled;
    for (let i = 0; i < 150; i++) {
      const state = await worker.evaluate(async id => (await chrome.storage.session.get(`tab:${id}`))[`tab:${id}`], tabId);
      enabled = { ok: Boolean(state?.enabled), code: state?.code };
      if (enabled.ok) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (!enabled.ok) console.log('Fixture bridge diagnostic:', await page.evaluate(async () => {
      try { await globalThis.__xiyiClipboardBridge?.init('diagnostic'); return 'init succeeded'; }
      catch (error) { return String(error); }
    }));
    assert.equal(enabled.ok, true, JSON.stringify(enabled));
    console.log('MV3 scripts injected into the fixture document.');
    await page.bringToFront();
    await page.locator('canvas').click();
    // Wait on observable effects, not arbitrary sleeps.
    for (let i = 0; i < 100; i++) {
      if (await worker.evaluate(() => testClipboard.reads > 0)) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(await worker.evaluate(() => testClipboard.reads > 0), true, 'active desktop must be able to read');
    assert.equal(await page.evaluate(() => fixture.rfb.text), 'initial-remote', 'activation must not send the old clipboard');
    await worker.evaluate(() => {
      globalThis.tabLoadingEvents = [];
      chrome.tabs.onUpdated.addListener((id, change) => { if (change.status) tabLoadingEvents.push({ id, status: change.status }); });
    });
    await page.evaluate(() => new Promise(resolve => {
      const frame = document.createElement('iframe');
      frame.hidden = true;
      frame.onload = resolve;
      frame.src = '/heartbeat.html';
      document.body.append(frame);
    }));
    const afterFrame = await worker.evaluate(async id => ({ state: (await chrome.storage.session.get(`tab:${id}`))[`tab:${id}`], events: tabLoadingEvents }), tabId);
    console.log('Child-frame load diagnostic:', JSON.stringify({ enabled: afterFrame.state?.enabled, status: afterFrame.state?.code, events: afterFrame.events }));
    assert.equal(afterFrame.state?.enabled, true, 'a child-frame load must not pause the main experiment document');
    await worker.evaluate(() => { testClipboard.text = 'A'; });
    await page.waitForFunction(() => fixture.rfb.text === 'A');
    await page.evaluate(() => fixture.remoteCopy('B'));
    for (let i = 0; i < 100; i++) {
      if (await worker.evaluate(() => testClipboard.text === 'B')) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(await worker.evaluate(() => testClipboard.text), 'B');
    await page.keyboard.press('Control+Shift+V');
    await page.waitForFunction(() => fixture.rfb.pastes.includes('B'));
    await worker.evaluate(() => { testClipboard.text = 'C'; });
    // This paste deliberately races the 250ms poll.
    await page.keyboard.press('Control+V');
    await page.waitForFunction(() => fixture.rfb.pastes.includes('C'));
    assert.deepEqual(await page.evaluate(() => fixture.rfb.pastes), ['B', 'C']);
    const sql = "ALTER TABLE borrow_static DROP PARTITION (borrow_month='2026-03');\nSHOW PARTITIONS borrow_static;";
    await worker.evaluate(text => { testClipboard.text = text.replace(/\n/g, '\r\n'); }, sql);
    await page.keyboard.press('Control+Shift+V');
    await page.waitForFunction(text => fixture.rfb.pastes.includes(text), sql);
    const transfers = await page.evaluate(() => fixture.rfb.transfers.length);
    await page.evaluate(text => fixture.remoteCopy(text), sql);
    const reads = await worker.evaluate(() => testClipboard.reads);
    for (let i = 0; i < 100; i++) {
      if (await worker.evaluate(n => testClipboard.reads >= n + 3, reads)) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(await page.evaluate(() => fixture.rfb.transfers.length), transfers, 'CRLF/LF echo must not loop');
    assert.equal(await worker.evaluate(() => testClipboard.text), sql.replace(/\n/g, '\r\n'), 'an echo must not rewrite the system clipboard');
    assert.equal(await page.locator('#__xiyi_clipboard_notice').count(), 1, 'paste should show a short toast');
    const backgroundPage = await context.newPage();
    await backgroundPage.goto('about:blank');
    await backgroundPage.bringToFront();
    const before = await worker.evaluate(() => testClipboard.writes);
    await page.evaluate(() => fixture.remoteCopy('background-copy'));
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(await worker.evaluate(() => testClipboard.writes), before);
    await page.bringToFront();
    await page.locator('canvas').click();
    await worker.evaluate(() => { testClipboard.failNextRead = true; });
    let failedState;
    for (let i = 0; i < 100; i++) {
      failedState = await worker.evaluate(async id => (await chrome.storage.session.get(`tab:${id}`))[`tab:${id}`], tabId);
      if (failedState?.level === 'error') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(failedState?.code, 'SYNC_FAILED', 'preserve the original response code instead of converting it to CONTEXT_LOST');
    const exported = await worker.evaluate(id => broker.handle({ type: 'POPUP_DIAGNOSTICS', tabId: id },
      { id: chrome.runtime.id, url: chrome.runtime.getURL('popup.html') }), tabId);
    assert.equal(exported.ok, true);
    assert.ok(exported.diagnostics.events.some(event => event.event === 'ERROR' && event.stage === 'OFFSCREEN_IO' && event.kind === 'MESSAGE_PORT_CLOSED'));
    assert.ok(exported.diagnostics.events.some(event => event.event === 'STATUS' && event.code === 'SYNC_FAILED' && event.level === 'error'));
    assert.equal(JSON.stringify(exported.diagnostics).includes(sql), false);
    const disabled = await worker.evaluate(id => broker.handle({ type: 'POPUP_DISABLE', tabId: id },
      { id: chrome.runtime.id, url: chrome.runtime.getURL('popup.html') }), tabId);
    assert.equal(disabled.ok, true);
    await page.bringToFront();
    await page.locator('canvas').click();
    await page.evaluate(() => { document.getElementById('clipboardText').value = 'manual-after-pause'; document.getElementById('clipboardBtn').onclick(); });
    assert.equal(await page.evaluate(() => fixture.rfb.text), 'manual-after-pause');
    await page.reload();
    await page.waitForFunction(() => globalThis.fixture?.ready);
    await page.locator('canvas').click();
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(await worker.evaluate(async id => (await chrome.storage.session.get(`tab:${id}`))[`tab:${id}`].enabled, tabId), false, 'manual pause survives page refresh');
    assert.deepEqual(errors, []);
    console.log('PASS: MV3 auto-activation, A→B→C, multiline SQL/CRLF, trusted shortcuts, background isolation, pause across refresh and failure-stage diagnostic export.');
    console.log('School network and system clipboard were replaced at the test boundaries; no user experiment was accessed.');
  } finally { await context.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
