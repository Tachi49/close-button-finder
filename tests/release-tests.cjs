'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { packageExtension, makeZip, crc32 } = require('../tools/package-extension.cjs');
const root = path.resolve(__dirname, '..');
const manifest = require('../manifest.json');
const files = require('../release-files.json');
assert.equal(new Set(files).size, files.length);
assert.equal(require('../package.json').version, manifest.version);
assert.equal(manifest.incognito, 'not_allowed');
assert.deepEqual([...manifest.permissions].sort(), ['contextMenus', 'storage']);
assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none'/);
for (const file of files) {
  assert.ok(!/tests|screenshots|backup|node_modules/.test(file));
  const data = fs.readFileSync(path.join(root, file));
  if (!file.endsWith('.png')) {
    const source = data.toString('utf8');
    assert.doesNotMatch(source, /[A-Z]:[\\/]Users[\\/]|\/Users\/|\/home\//, file);
    if (file.endsWith('.js')) {
      execFileSync(process.execPath, ['--check', path.join(root, file)]);
      assert.doesNotMatch(source, /\beval\s*\(|new Function\s*\(|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/, file);
    }
    if (file.endsWith('.html')) {
      assert.doesNotMatch(source, /<script(?![^>]*src=)|\son\w+=/i, file);
      for (const match of source.matchAll(/(?:src|href)="([^"]+)"/g)) assert.ok(files.includes(match[1]), `${file}: missing ${match[1]}`);
    }
  }
}
assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
assert.deepEqual(makeZip([{ name: 'a.txt', data: Buffer.from('test') }]), makeZip([{ name: 'a.txt', data: Buffer.from('test') }]));
const a = packageExtension(), b = packageExtension();
assert.equal(a.sha256, b.sha256);
const list = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? list(path.join(directory, entry.name)) : [path.relative(b.directory, path.join(directory, entry.name)).replaceAll('\\', '/')]);
assert.deepEqual(list(b.directory).sort(), [...files].sort());
console.log(JSON.stringify({ releaseFiles: files.length, syntax: 'passed', noExternalCodeOrNetworkAPI: true, deterministicZip: true, sha256: b.sha256 }, null, 2));
