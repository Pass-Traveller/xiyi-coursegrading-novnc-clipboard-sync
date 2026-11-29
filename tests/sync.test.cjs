const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SyncController, validateText, nonChineseCharacters } = require('../extension/sync-core.js');

function rig() {
  const state = { local: 'outside-old', active: true, sent: [], writes: [], statuses: [] };
  const sync = new SyncController({
    readLocal: async () => state.local,
    writeLocal: async text => { state.local = text; state.writes.push(text); },
    sendRemote: async payload => { state.sent.push(payload); return { ok: true }; },
    isActive: () => state.active,
    status: value => state.statuses.push(value)
  });
  sync.start({ text: 'remote-existing', revision: 0 });
  return { state, sync };
}

test('initial polling records a baseline without replacing the container clipboard', async () => {
  const { state, sync } = rig();
  await sync.tick();
  assert.deepEqual(state.sent, []);
  state.local = 'select * from courses;\n';
  await sync.tick();
  assert.equal(state.sent[0].text, 'select * from courses;\n');
});

test('a first explicit paste sends the local clipboard, including empty text', async () => {
  const { state, sync } = rig();
  state.local = '';
  await sync.tick({ paste: 'ctrl-v' });
  assert.deepEqual(state.sent, [{ text: '', revision: 0, paste: 'ctrl-v' }]);
});

test('container B supersedes external A and later external C supersedes B', async () => {
  const { state, sync } = rig();
  await sync.tick();
  state.local = 'A';
  await sync.tick();
  await sync.receiveRemote('A', 1); // echo of our own send
  assert.deepEqual(state.writes, []);
  await sync.receiveRemote('B', 2);
  assert.equal(state.local, 'B');
  await sync.tick();
  assert.deepEqual(state.sent.map(x => x.text), ['A']);
  await sync.tick({ paste: 'ctrl-shift-v' });
  assert.equal(state.sent.at(-1).text, 'B');
  state.local = 'C';
  await sync.tick();
  assert.equal(state.sent.at(-1).text, 'C');
});

test('an in-flight stale external read cannot overwrite a new container copy', async () => {
  const { state, sync } = rig();
  await sync.tick();
  let release;
  sync.io.readLocal = () => new Promise(resolve => { release = resolve; });
  const pending = sync.tick();
  await new Promise(resolve => setImmediate(resolve));
  await sync.receiveRemote('new-container', 1);
  release('stale-external');
  await pending;
  assert.deepEqual(state.sent, []);
  assert.equal(state.local, 'new-container');
});

test('background tabs neither send nor write; a changed external clipboard wins on return', async () => {
  const { state, sync } = rig();
  await sync.tick();
  state.active = false;
  await sync.receiveRemote('background-container', 1);
  state.local = 'external-after-switch';
  await sync.tick();
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.sent, []);
  state.active = true;
  await sync.tick();
  assert.equal(state.sent.at(-1).text, 'external-after-switch');
});

test('an unchanged local clipboard yields to a pending container copy after refocus', async () => {
  const { state, sync } = rig();
  await sync.tick();
  state.active = false;
  await sync.receiveRemote('B', 1);
  state.active = true;
  await sync.tick();
  assert.equal(state.local, 'B');
  assert.deepEqual(state.sent, []);
});

test('immediate paste after refocus applies a queued container copy before replaying', async () => {
  const { state, sync } = rig();
  await sync.tick();
  state.active = false;
  await sync.receiveRemote('B', 1);
  state.active = true;
  assert.equal(await sync.tick({ paste: 'ctrl-v' }), true);
  assert.equal(state.local, 'B');
  assert.deepEqual(state.sent, [{ text: 'B', revision: 1, paste: 'ctrl-v' }]);
});

test('pause invalidates pending reads and leaves manual clipboard behavior alone', async () => {
  const { state, sync } = rig();
  let release;
  sync.io.readLocal = () => new Promise(resolve => { release = resolve; });
  const pending = sync.tick({ paste: 'ctrl-v' });
  await new Promise(resolve => setImmediate(resolve));
  sync.stop();
  release('must-not-send');
  await pending;
  await sync.receiveRemote('must-not-write', 1);
  assert.deepEqual(state.sent, []);
  assert.deepEqual(state.writes, []);
});


test('Unicode text is sent exactly and non-Chinese characters are reported', async () => {
  const { state, sync } = rig();
  const text = 'SELECT 姓名, age FROM 学生 WHERE remark = ’ok’; -- é 🙂';
  state.local = text;
  assert.equal(await sync.tick({ paste: 'ctrl-v' }), true);
  assert.deepEqual(state.sent, [{ text, revision: 0, paste: 'ctrl-v' }]);
  const warned = state.statuses.find(status => status.code === 'PASTED' && status.detail === '’é🙂');
  assert.equal(Boolean(warned), true);
});

test('Chinese-only Unicode text is sent without a non-Chinese warning', async () => {
  const { state, sync } = rig();
  state.local = '注释：中文内容\n';
  assert.equal(await sync.tick({ paste: 'ctrl-v' }), true);
  assert.equal(state.sent[0].text, '注释：中文内容\n');
  assert.equal(state.statuses.some(status => status.code === 'NON_CHINESE_TEXT'), false);
});

test('unsupported or oversized text never reaches the container and never gets truncated', async () => {
  const { state, sync } = rig();
  for (const text of ['\u0000', 'x'.repeat(4097), '\u001b[31m']) {
    state.local = text;
    assert.equal(await sync.tick({ paste: 'ctrl-v' }), false);
  }
  assert.deepEqual(state.sent, []);
  state.local = 'x'.repeat(4096);
  await sync.tick({ paste: 'ctrl-v' });
  assert.equal(state.sent.at(-1).text.length, 4096);
});

test('clipboard permission failures stop synchronization instead of repeatedly reading', async () => {
  const { state, sync } = rig();
  let reads = 0;
  sync.io.readLocal = async () => { reads++; throw new Error('CLIPBOARD_DENIED'); };
  await sync.tick();
  await sync.tick();
  assert.equal(reads, 1);
  assert.equal(sync.enabled, false);
  assert.equal(state.statuses.at(-1).code, 'CLIPBOARD_DENIED');
});

test('a stale page revision is retried on explicit paste without replaying twice', async () => {
  const { state, sync } = rig();
  let calls = 0;
  sync.io.sendRemote = async payload => {
    calls++;
    if (calls === 1) return { ok: false, code: 'STALE', snapshot: { text: 'B', revision: 2 } };
    state.sent.push(payload);
    return { ok: true };
  };
  await sync.tick({ paste: 'ctrl-v' });
  assert.equal(calls, 2);
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0].text, 'B');
});


test('non-Chinese character inventory is bounded in status details', () => {
  const characters = Array.from({ length: 40 }, (_, index) => String.fromCodePoint(0x100 + index)).join('');
  assert.equal(nonChineseCharacters(characters).length, 32);
  assert.equal(nonChineseCharacters(characters).endsWith('…'), true);
});

test('input validation accepts command whitespace and rejects non-string values', () => {
  assert.equal(validateText('\tSHOW TABLES;\r\n'), null);
  assert.equal(validateText(''), null);
  assert.equal(validateText('中文 é 🙂'), null);
  assert.equal(validateText({ text: 'abc' }), 'INVALID_TEXT');
});

test('unsupported container content blocks stale external paste until a new valid copy', async () => {
  for (const remote of ['\u0000', 'x'.repeat(4097)]) {
    const { state, sync } = rig();
    await sync.tick();
    await sync.receiveRemote(remote, 1);
    assert.equal(await sync.tick({ paste: 'ctrl-v' }), false);
    assert.deepEqual(state.sent, []);
    assert.deepEqual(state.writes, []);
    state.local = 'new-valid-external';
    await sync.tick({ paste: 'ctrl-v' });
    assert.equal(state.sent.at(-1).text, 'new-valid-external');
  }
});

test('lost document authorization stops interception instead of silently swallowing paste', async () => {
  const { state, sync } = rig();
  sync.io.readLocal = async () => { throw new Error('STALE_DOCUMENT'); };
  await sync.tick({ paste: 'ctrl-v' });
  assert.equal(sync.enabled, false);
  assert.equal(state.statuses.at(-1).code, 'STALE_DOCUMENT');
});

const multilineSQL = "ALTER TABLE borrow_static DROP PARTITION (borrow_month='2026-03');\nSHOW PARTITIONS borrow_static;";

test('Windows multiline SQL is sent with the same LF line endings as the platform textarea', async () => {
  const { state, sync } = rig();
  state.local = multilineSQL.replace(/\n/g, '\r\n');
  assert.equal(await sync.tick({ paste: 'ctrl-shift-v' }), true);
  assert.deepEqual(state.sent, [{ text: multilineSQL, revision: 0, paste: 'ctrl-shift-v' }]);
});

test('Windows CRLF and a container LF echo cannot cause a multiline synchronization loop', async () => {
  const { state, sync } = rig();
  // Windows clipboard APIs may return CRLF even when the written text used LF.
  sync.io.readLocal = async () => state.local.replace(/\r?\n/g, '\r\n');
  await sync.tick();
  state.local = multilineSQL.replace(/\n/g, '\r\n');
  await sync.tick();
  await sync.receiveRemote(multilineSQL, 1);
  await sync.tick();
  await sync.tick();
  assert.equal(state.sent.length, 1, 'a line-ending-only difference is not a new external copy');
  assert.deepEqual(state.writes, [], 'our own multiline echo must not overwrite the OS clipboard');
  await sync.tick({ paste: 'ctrl-shift-v' });
  assert.equal(state.sent.at(-1).text, multilineSQL);
});

test('container multiline text survives a Windows clipboard roundtrip without being sent back', async () => {
  const { state, sync } = rig();
  sync.io.readLocal = async () => state.local.replace(/\r?\n/g, '\r\n');
  await sync.tick();
  await sync.receiveRemote(multilineSQL, 1);
  await sync.tick();
  assert.deepEqual(state.sent, []);
  assert.deepEqual(state.writes, [multilineSQL]);
});

test('normalization preserves blank lines, indentation and an intentional final newline', async () => {
  const { state, sync } = rig();
  state.local = '\tSELECT 1;\r\n\r\n  SELECT 2;\r';
  await sync.tick({ paste: 'ctrl-shift-v' });
  assert.equal(state.sent[0].text, '\tSELECT 1;\n\n  SELECT 2;\n');
});
