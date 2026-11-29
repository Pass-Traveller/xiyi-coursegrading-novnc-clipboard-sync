'use strict';
const buffer = document.getElementById('clipboard');
// The offscreen document cannot gain OS focus. execCommand operates entirely
// inside this extension document; no user tab or selection is touched.
async function readClipboard() {
  try {
    if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
  } catch { /* Offscreen focus restrictions: use the extension DOM fallback. */ }
  buffer.value = '';
  buffer.focus();
  buffer.select();
  if (!document.execCommand('paste')) throw new Error('CLIPBOARD_DENIED');
  return buffer.value;
}
async function writeClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return; }
  } catch { /* Same fallback, without touching the visible page. */ }
  buffer.value = text;
  buffer.select();
  if (!document.execCommand('copy')) throw new Error('CLIPBOARD_DENIED');
}
let queue = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== 'offscreen' || sender.id !== chrome.runtime.id || sender.tab) return false;
  queue = queue.then(async () => {
    try {
      if (message.type === 'CLIP_READ') {
        const text = await readClipboard();
        respond(text.length <= 1048576 ? { ok: true, text } : { ok: false, code: 'TOO_LONG' });
      } else if (message.type === 'CLIP_WRITE') {
        const invalid = XiyiSync.validateText(message.text);
        if (invalid) { respond({ ok: false, code: invalid }); return; }
        await writeClipboard(message.text);
        respond({ ok: true });
      } else respond({ ok: false, code: 'INVALID_TEXT' });
    } catch { respond({ ok: false, code: 'CLIPBOARD_DENIED' }); }
    finally { buffer.value = ''; }
  });
  return true;
});
