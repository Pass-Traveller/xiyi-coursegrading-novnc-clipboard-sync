(function (root) {
  'use strict';
  function validateText(text) {
    if (typeof text !== 'string') return 'INVALID_TEXT';
    if (text.length > 4096) return 'TOO_LONG';
    // RFB transports clipboard bytes. Printable Unicode is valid here; the page
    // bridge encodes it as UTF-8 before calling noVNC. Control and surrogate
    // code points remain invalid because they cannot be safely represented.
    if (/\p{C}/u.test(text.replace(/[\t\r\n]/g, ''))) return 'UNSUPPORTED_TEXT';
    return null;
  }
  function nonChineseCharacters(text) {
    const characters = text.match(/[^\p{Script=Han}\t\r\n\x20-\x7e]/gu) || [];
    const unique = Array.from(new Set(characters));
    return unique.length <= 32 ? unique.join('') : unique.slice(0, 31).join('') + '…';
  }
  function normalizeLineEndings(text) {
    return typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : text;
  }

  class SyncController {
    constructor(io) {
      this.io = io;
      this.enabled = false;
      this.epoch = 0;
      this.busy = false;
      this.writeTail = Promise.resolve();
    }
    start(snapshot) {
      this.epoch++;
      this.enabled = true;
      this.baseline = undefined;
      this.revision = snapshot.revision;
      this.remoteText = normalizeLineEndings(snapshot.text);
      this.pendingRemote = null;
      this.expectedEcho = undefined;
      this.blockedRemote = snapshot.blocked || validateText(snapshot.text);
      this.lastStatus = null;
    }
    stop() {
      this.enabled = false;
      this.epoch++;
      this.pendingRemote = null;
      this.baseline = undefined;
      this.expectedEcho = undefined;
      this.remoteText = undefined;
      this.blockedRemote = null;
    }
    active() { return this.enabled && this.io.isActive(); }
    report(code, level = 'info', detail = undefined) {
      const statusKey = `${level}:${code}:${detail || ''}`;
      if (statusKey === this.lastStatus) return;
      this.lastStatus = statusKey;
      this.io.status({ code, level, ...(detail ? { detail } : {}) });
    }
    fail(error) {
      const code = error?.message || 'SYNC_FAILED';
      if (code === 'INACTIVE') return;
      this.stop();
      this.report(code, 'error');
    }
    async receiveRemote(text, revision) {
      if (!this.enabled || !Number.isSafeInteger(revision) || revision <= this.revision) return;
      const invalid = validateText(text);
      if (invalid) { this.blockRemote(revision, invalid); return; }
      const characters = nonChineseCharacters(text);
      text = normalizeLineEndings(text);
      this.revision = revision;
      this.remoteText = text;
      this.blockedRemote = null;
      this.epoch++;
      if (text === this.expectedEcho) {
        this.expectedEcho = undefined;
        return;
      }
      this.expectedEcho = undefined;
      this.pendingRemote = { text, epoch: this.epoch };
      if (characters) this.report('NON_CHINESE_TEXT', 'warning', characters);
      if (this.active()) await this.flushRemote();
    }
    blockRemote(revision, code) {
      if (!this.enabled || !Number.isSafeInteger(revision) || revision <= this.revision) return;
      this.revision = revision;
      this.epoch++;
      this.blockedRemote = code;
      this.pendingRemote = null;
      this.expectedEcho = undefined;
      this.remoteText = undefined;
      this.report(code, 'warning');
    }
    async flushRemote() {
      const pending = this.pendingRemote;
      if (!pending) return;
      this.writeTail = this.writeTail.then(async () => {
        if (!this.active() || this.pendingRemote !== pending || pending.epoch !== this.epoch) return;
        await this.io.writeLocal(pending.text);
        if (!this.enabled || this.pendingRemote !== pending || pending.epoch !== this.epoch) return;
        this.baseline = pending.text;
        this.pendingRemote = null;
        this.report('FROM_CONTAINER');
      }).catch(error => this.fail(error));
      await this.writeTail;
    }
    async tick({ paste = null } = {}) {
      if (!this.active() || (this.busy && !paste)) return false;
      // A paste can supersede a poll. Versions invalidate whichever read finishes late.
      if (paste) {
        this.epoch++;
        // Invalidating older reads must not invalidate a still-current remote
        // copy queued while the desktop was unfocused.
        if (this.pendingRemote) this.pendingRemote.epoch = this.epoch;
      }
      this.busy = true;
      try {
        for (let attempt = 0; attempt < (paste ? 2 : 1); attempt++) {
          await this.writeTail;
          if (!this.active()) return false;
          const readEpoch = this.epoch;
          const rawText = await this.io.readLocal();
          // Windows clipboard reads can restore CRLF after an LF write, while
          // HTML textarea.value and the Linux container use LF. Compare and
          // send one representation so multiline echoes are not new copies.
          const text = normalizeLineEndings(rawText);
          if (!this.active()) return false;
          if (readEpoch !== this.epoch) {
            if (paste) continue;
            return false;
          }
          const initial = this.baseline === undefined;
          const changed = !initial && text !== this.baseline;
          const invalid = validateText(rawText);
          if (invalid) {
            this.baseline = text;
            this.pendingRemote = null;
            this.report(invalid, 'warning');
            return false;
          }
          if (!changed && this.pendingRemote) {
            await this.flushRemote();
            if (paste) continue;
            return true;
          }
          this.baseline = text;
          if (!changed && this.blockedRemote) {
            this.report(this.blockedRemote, 'warning');
            return false;
          }
          if (!paste && !changed) return true;
          this.blockedRemote = null;
          this.pendingRemote = null;
          const result = await this.io.sendRemote({ text, revision: this.revision, paste });
          if (!this.active()) return false;
          if (!result.ok) {
            if (result.code === 'STALE' && result.snapshot) {
              if (result.snapshot.blocked) this.blockRemote(result.snapshot.revision, result.snapshot.blocked);
              else await this.receiveRemote(result.snapshot.text, result.snapshot.revision);
              if (paste) continue;
              return false;
            }
            throw new Error(result.code || 'ADAPTER_FAILED');
          }
          this.expectedEcho = text;
          this.remoteText = text;
          const characters = nonChineseCharacters(text);
          if (!paste && characters) this.report('NON_CHINESE_TEXT', 'warning', characters);
          this.report(paste ? 'PASTED' : 'TO_CONTAINER', 'info', paste ? characters : undefined);
          return true;
        }
        this.report('RETRY_PASTE', 'warning');
        return false;
      } catch (error) {
        this.fail(error);
        return false;
      } finally {
        this.busy = false;
      }
    }
  }
  const api = { SyncController, validateText, nonChineseCharacters };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.XiyiSync = api;
})(globalThis);
