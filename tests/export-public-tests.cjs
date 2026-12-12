'use strict';
// Checks tools/export-public.cjs: allowlist selection, refusals, and the PII scan.
// Works in a temp folder under the OS temp directory and removes it at the end.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { exportPublic, selectFiles, checkSelection, scanText, globToRegExp, GENERIC_PATTERNS } = require('../tools/export-public.cjs');

const root = path.resolve(__dirname, '..');
const releaseFiles = require('../release-files.json');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoda-export-test-'));
const write = (dir, rel, text) => {
  const file = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

try {
  // Glob rules.
  assert.ok(globToRegExp('icons/*.png').test('icons/icon16.png'));
  assert.ok(!globToRegExp('icons/*.png').test('icons/sub/icon16.png'));
  assert.ok(globToRegExp('**/*.log').test('a.log'));
  assert.ok(globToRegExp('**/*.log').test('tests/x/a.log'));

  // PII scan: built from pieces so this source does not match the patterns itself.
  const userPath = 'C:' + '\\' + 'Users' + '\\' + 'someone';
  assert.equal(scanText('a.md', `see ${userPath}\n`).length, 1);
  assert.equal(scanText('a.md', 'C:/' + 'Users/someone').length, 1);
  assert.equal(scanText('a.md', 'App' + 'Data').length, 1);
  assert.equal(scanText('a.md', 'me@' + 'gmail.com')[0].pattern, 'Gmail address');
  assert.equal(scanText('a.md', 'mail me: someone@' + 'foo.org').length, 1);
  assert.equal(scanText('a.md', 'placeholder: noreply@example.com, a@example.org').length, 0);
  assert.equal(scanText('a.md', 'playwright@1.62.1 and <ID>+<user>@users.noreply.github.com').length, 0);
  const extra = [{ name: 'test handle', re: /secret-handle/i }];
  assert.equal(scanText('a.md', 'by Secret-Handle', [...GENERIC_PATTERNS, ...extra])[0].pattern, 'test handle');
  assert.equal(scanText('a.md', 'by Secret-Handle').length, 0);

  // Selection checks.
  assert.deepEqual(checkSelection(['a.js'], ['a.js']), []);
  assert.match(checkSelection([], ['a.js']).join('\n'), /Release file not in the public allowlist: a\.js/);
  for (const bad of ['AGENTS.md', 'CLAUDE.md', 'REPORT.md', 'TASK.md', 'docs/TASK.md', 'output/x.json', 'public-export.private.json', 'PUBLICATION_AUDIT.md']) {
    assert.match(checkSelection([bad], []).join('\n'), /Must not be published/, bad);
  }

  // A small fake repository.
  const fake = path.join(base, 'repo');
  write(fake, 'manifest.json', '{}\n');
  write(fake, 'README.md', '# demo\n');
  write(fake, 'AGENTS.md', 'internal\n');
  write(fake, 'docs/a.md', 'doc\n');
  write(fake, 'docs/debug.log', 'log\n');
  write(fake, 'output/result.json', '{}\n');
  const config = { include: ['manifest.json', 'README.md', 'docs/'], exclude: ['**/*.log'] };
  assert.deepEqual(selectFiles(fake, config).files, ['README.md', 'docs/a.md', 'manifest.json']);
  assert.match(selectFiles(fake, { include: ['missing.md'] }).problems.join(), /Allowlisted file is missing/);

  const ok = exportPublic({ root: fake, target: path.join(base, 'out-ok'), config, releaseFiles: ['manifest.json'] });
  assert.deepEqual(ok.files, ['README.md', 'docs/a.md', 'manifest.json']);
  assert.deepEqual(ok.hits, []);
  assert.ok(!fs.existsSync(path.join(base, 'out-ok', 'AGENTS.md')));

  // Refusals: non-empty target, target inside the repository, forbidden file, missing release file.
  assert.throws(() => exportPublic({ root: fake, target: path.join(base, 'out-ok'), config, releaseFiles: [] }), /not empty/);
  assert.throws(() => exportPublic({ root: fake, target: path.join(fake, 'export'), config, releaseFiles: [] }), /outside this repository/);
  assert.throws(() => exportPublic({ root: fake, target: fake, config, releaseFiles: [] }), /outside this repository/);
  assert.throws(() => exportPublic({ root: fake, target: path.join(base, 'out-agents'), config: { include: ['AGENTS.md'] }, releaseFiles: [] }), /Must not be published/);
  assert.throws(() => exportPublic({ root: fake, target: path.join(base, 'out-output'), config: { include: ['output/'] }, releaseFiles: [] }), /Must not be published/);
  assert.throws(() => exportPublic({ root: fake, target: path.join(base, 'out-release'), config, releaseFiles: ['background.js'] }), /Release file not in the public allowlist/);
  assert.ok(!fs.existsSync(path.join(base, 'out-agents')) && !fs.existsSync(path.join(base, 'out-release')));

  // PII in a copied file makes the export report hits.
  write(fake, 'docs/b.md', `path ${userPath}\n`);
  const bad = exportPublic({ root: fake, target: path.join(base, 'out-pii'), config, releaseFiles: [] });
  assert.deepEqual(bad.hits.map(hit => `${hit.file}:${hit.line}`), ['docs/b.md:1']);

  // The real repository with its own public-files.json (generic patterns only; the CLI adds the private ones).
  const real = exportPublic({ root, target: path.join(base, 'public') });
  assert.deepEqual(real.hits, [], JSON.stringify(real.hits));
  for (const file of releaseFiles) assert.ok(real.files.includes(file), file);
  for (const file of ['AGENTS.md', 'CLAUDE.md', 'REPORT.md', 'TASK.md', 'public-export.private.json', 'PUBLICATION_AUDIT.md', 'REVIEW_2.1.1.md']) {
    assert.ok(!real.files.includes(file), file);
  }
  assert.ok(!real.files.some(file => /^(output|dist|screenshots|node_modules)\//.test(file)));
  console.log(JSON.stringify({ exportPublic: 'passed', publicFiles: real.files.length }, null, 2));
} finally {
  const relative = path.relative(os.tmpdir(), base);
  if (!relative.startsWith('kokoda-export-test-') || relative.includes(path.sep)) throw new Error('Unsafe temp path');
  fs.rmSync(base, { recursive: true, force: true });
}
