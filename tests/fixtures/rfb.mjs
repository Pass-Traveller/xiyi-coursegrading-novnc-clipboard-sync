// Only the remote server boundary is simulated. The extension runs unchanged.
export default class RFB extends EventTarget {
  constructor(target) {
    super(); this._target = target; this._rfb_connection_state = 'connected';
    this._viewOnly = false; this.text = 'initial-remote'; this.keys = []; this.pastes = []; this.transfers = [];
  }
  clipboardPasteFrom(text) { this.text = text; this.transfers.push(text); }
  sendKey(keysym, code, down) {
    this.keys.push({ code, down });
    if ((code === 'KeyV' || code === 'Insert') && down) this.pastes.push(this.text);
  }
}
