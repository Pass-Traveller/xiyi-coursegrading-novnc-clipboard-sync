const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
execFileSync(process.execPath, [path.join(__dirname, 'check.cjs')], { stdio: 'inherit' });
const version = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json'))).version;
const files = ['manifest.json', 'auto-start.js', 'sync-core.js', 'diagnostics.js', 'broker.js', 'background.js', 'update-check.js', 'content.js', 'page-bridge.js', 'offscreen.html', 'offscreen.js', 'popup.html', 'popup.css', 'popup.js'];
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });
const target = path.join(dist, `xiyi-clipboard-sync-${version}.zip`);
// Python's standard library creates a ZIP with portable UTF-8 metadata. All
// archive paths are an explicit allowlist; saved HTML and node_modules stay out.
const source = `import pathlib, sys, zipfile, json\nroot=pathlib.Path(sys.argv[1])\nfiles=json.loads(sys.argv[3])\nwith zipfile.ZipFile(sys.argv[2], 'w', zipfile.ZIP_DEFLATED) as z:\n for name in files:\n  z.write(root/'extension'/name, 'extension/'+name)\n z.write(root/'README.md', 'README.md')\nwith zipfile.ZipFile(sys.argv[2]) as z:\n assert z.testzip() is None\n assert set(z.namelist()) == {'extension/'+name for name in files}|{'README.md'}\n`;
execFileSync('python', ['-c', source, root, target, JSON.stringify(files)], { stdio: 'inherit' });
console.log(`Packaged ${files.length} extension files + README: ${target}`);
