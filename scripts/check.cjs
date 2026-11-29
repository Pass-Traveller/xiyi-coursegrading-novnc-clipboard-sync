const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../extension');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.deepEqual(manifest.host_permissions, ['http://10.166.24.5/*', 'https://api.github.com/*']);
assert.deepEqual(manifest.content_scripts.map(script => script.matches), [['http://10.166.24.5/exp/doexpDeskDocker.jsp*']], 'Autodetection must stay limited to the school experiment endpoint');
for (const script of manifest.content_scripts) for (const file of script.js) assert.ok(fs.existsSync(path.join(root, file)));
assert.equal(manifest.externally_connectable, undefined);
assert.equal(manifest.web_accessible_resources, undefined);
for (const file of fs.readdirSync(root)) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  if (file.endsWith('.js')) new vm.Script(source, { filename: file });
  if (file.endsWith('.html')) {
    for (const match of source.matchAll(/(?:src|href)="([^"#]+)"/g)) {
      assert.ok(!/^https?:/.test(match[1]), 'No remote extension resources');
      assert.ok(fs.existsSync(path.join(root, match[1])), `Missing resource: ${match[1]}`);
    }
  }
  assert.ok(!/judgeParam=|desktopParam=|uploadParam|20242272/.test(source), `Saved session data leaked into ${file}`);
}
for (const file of [manifest.background.service_worker, manifest.action.default_popup]) assert.ok(fs.existsSync(path.join(root, file)));
console.log('PASS: JavaScript syntax, MV3 manifest, local resources, restricted autodetection and session-data checks.');
