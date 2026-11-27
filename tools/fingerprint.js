'use strict';
// Prints the same fingerprints and release code that the live site shows on /verify.
// Anyone with the source can run `npm run fingerprint` and compare.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const pub = (f) => path.join(root, 'public', f);
// Must match server.js: [...LOCKED, 'index.html', 'how.html', 'transparency.html'] then server.js, in this order.
const names = ['mode.js', 'i18n.js', 'qr.js', 'app.js', 'style.css', 'pages.css', 'jsqr.js', 'index.html', 'how.html', 'transparency.html'];
const files = [];
for (const f of names) {
  if (!fs.existsSync(pub(f))) continue;
  files.push({ name: f, sha256: crypto.createHash('sha256').update(fs.readFileSync(pub(f))).digest('hex') });
}
files.push({ name: 'server.js', sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'server.js'))).digest('hex') });
const all = crypto.createHash('sha256').update(files.map((x) => `${x.name}:${x.sha256}`).join('\n')).digest('hex').toUpperCase();
for (const f of files) console.log(`${f.sha256}  ${f.name}`);
console.log(`\nRelease code: NS-${all.slice(0, 4)}-${all.slice(4, 8)}-${all.slice(8, 12)}`);
