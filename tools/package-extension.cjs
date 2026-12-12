'use strict';
// Deterministic, uncompressed ZIP32 writer. No runtime or development dependency is shipped.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const files = require('../release-files.json');
function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZip(entries) {
  const bodies = [], directory = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const filename = Buffer.from(name, 'utf8'), crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6); header.writeUInt16LE(33, 12); // UTF-8; 1980-01-01
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    bodies.push(header, filename, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    header.copy(central, 8, 6, 28); // flags, method, time, CRC, sizes, name length
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    offset += header.length + filename.length + data.length;
  }
  const centralData = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralData.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...bodies, centralData, end]);
}
function packageExtension() {
  const version = require('../manifest.json').version;
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  if (fs.realpathSync(dist) !== dist) throw new Error('dist must be a real directory in this workspace');
  const stage = fs.mkdtempSync(path.join(dist, 'unpacked-'));
  const entries = [...files].sort().map(name => {
    if (!/^[a-zA-Z0-9_./-]+$/.test(name) || name.split('/').includes('..') || path.isAbsolute(name)) throw new Error('Unsafe release path');
    const source = path.join(root, name);
    if (fs.realpathSync(source) !== source) throw new Error('Symlink in release input');
    const data = fs.readFileSync(source);
    const destination = path.join(stage, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.writeFileSync(destination, data);
    return { name, data };
  });
  const archive = makeZip(entries), sha256 = crypto.createHash('sha256').update(archive).digest('hex');
  const name = `kokoda-close-button-finder-${version}.zip`;
  fs.writeFileSync(path.join(dist, name), archive);
  fs.writeFileSync(path.join(dist, `${name}.sha256`), `${sha256}  ${name}\n`);
  return { version, files: entries.length, bytes: archive.length, sha256, directory: stage, archive: path.join(dist, name) };
}
module.exports = { packageExtension, makeZip, crc32 };
if (require.main === module) console.log(JSON.stringify(packageExtension(), null, 2));
