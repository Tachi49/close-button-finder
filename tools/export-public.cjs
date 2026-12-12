'use strict';
// Copies the files allowed by public-files.json from this working tree into a new folder for the public
// repository, then checks the copy for personal information. Plain Node, no dependencies.
// Usage: node tools/export-public.cjs <new empty folder outside this repository>
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');

// Never copied, whatever public-files.json says. Matched against the relative path (forward slashes).
const FORBIDDEN = [
  { test: p => /(^|\/)(AGENTS|CLAUDE|REPORT|TASK)\.md$/i.test(p), reason: 'internal agent notes' },
  { test: p => /^output\//i.test(p), reason: 'generated output' },
  { test: p => /(^|\/)(node_modules|dist|screenshots|\.git|\.review-backups)\//i.test(p), reason: 'generated or local folder' },
  { test: p => /^(PUBLICATION_AUDIT|REVIEW_2\.1\.1)\.md$/i.test(p), reason: 'internal record, not published' },
  { test: p => /(^|\/)public-export\.private\.json$/i.test(p), reason: 'private PII patterns' },
];
// Top-level folders skipped while walking the working tree (never published; node_modules is large).
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'screenshots', 'output']);

// Generic personal-information patterns, checked in every copied file and path. The character classes
// keep this source from matching its own patterns. User-specific patterns live in
// public-export.private.json, which exists only in the private working repository and is never exported.
const GENERIC_PATTERNS = [
  { name: 'Windows user folder path', re: /[A-Z]:[\\/]+User[s]/i },
  { name: 'Windows app profile folder', re: /App[D]ata/i },
  { name: 'Gmail address', re: /@[g]mail/i },
];
const PRIVATE_PATTERNS_FILE = 'public-export.private.json';
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// Placeholder addresses that may appear in documents. Real addresses must not.
const ALLOWED_EMAIL_DOMAINS = new Set(['example.com', 'example.org', 'example.net']);

function toPosix(p) { return p.split(path.sep).join('/'); }

function globToRegExp(pattern) {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') { source += '(?:.*/)?'; i += 2; } else { source += '.*'; i += 1; }
    } else if (c === '*') source += '[^/]*';
    else if (c === '?') source += '[^/]';
    else source += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

function entryMatcher(entry) {
  if (typeof entry !== 'string' || !entry || entry.includes('\\') || entry.startsWith('/') || entry.split('/').includes('..')) {
    throw new Error(`Invalid allowlist entry: ${JSON.stringify(entry)}`);
  }
  const isFolder = entry.endsWith('/');
  const isGlob = /[*?]/.test(entry);
  const re = globToRegExp(isFolder ? `${entry}**` : entry);
  return { entry, isFolder, isGlob, test: p => re.test(p) };
}

function walk(root, dir = root, out = []) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    const rel = toPosix(path.relative(root, full));
    if (item.isSymbolicLink()) throw new Error(`Symlink in working tree is not supported: ${rel}`);
    if (item.isDirectory()) {
      if (dir === root && SKIP_DIRS.has(item.name)) continue;
      walk(root, full, out);
    } else if (item.isFile()) out.push(rel);
  }
  return out;
}

function selectFiles(root, config) {
  if (!config || !Array.isArray(config.include)) throw new Error('public-files.json needs an "include" array');
  const includes = config.include.map(entryMatcher);
  const excludes = (config.exclude || []).map(entryMatcher);
  const all = walk(root);
  const problems = [];
  for (const m of includes) {
    // Folders such as output/ are skipped while walking, so check the entry itself too.
    const rule = FORBIDDEN.find(r => r.test(m.isFolder ? `${m.entry}x` : m.entry));
    if (rule) { problems.push(`Must not be published (${rule.reason}): ${m.entry}`); continue; }
    if (!m.isFolder && !m.isGlob) {
      const full = path.join(root, m.entry);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) problems.push(`Allowlisted file is missing: ${m.entry}`);
    } else if (!all.some(p => m.test(p) && !excludes.some(x => x.test(p)))) {
      problems.push(`Allowlist entry matches no file: ${m.entry}`);
    }
  }
  const files = all.filter(p => includes.some(m => m.test(p)) && !excludes.some(m => m.test(p))).sort();
  return { files, problems };
}

function checkSelection(files, releaseFiles) {
  const problems = [];
  const selected = new Set(files);
  for (const file of releaseFiles) if (!selected.has(file)) problems.push(`Release file not in the public allowlist: ${file}`);
  for (const file of files) {
    const rule = FORBIDDEN.find(r => r.test(file));
    if (rule) problems.push(`Must not be published (${rule.reason}): ${file}`);
  }
  return problems;
}

function loadPrivatePatterns(root) {
  const file = path.join(root, PRIVATE_PATTERNS_FILE);
  if (!fs.existsSync(file)) {
    throw new Error(`${PRIVATE_PATTERNS_FILE} is missing. The export only runs from the private working repository, where this file lists the user-specific PII patterns.`);
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(data.patterns) || !data.patterns.length) throw new Error(`${PRIVATE_PATTERNS_FILE} has no patterns`);
  return data.patterns.map(({ name, regex, flags }) => ({ name: String(name), re: new RegExp(regex, flags || '') }));
}

function scanText(rel, text, patterns = GENERIC_PATTERNS) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const { name, re } of patterns) if (re.test(line)) hits.push({ file: rel, line: index + 1, pattern: name });
    for (const match of line.matchAll(EMAIL_RE)) {
      const domain = match[0].split('@')[1].toLowerCase();
      if (!ALLOWED_EMAIL_DOMAINS.has(domain)) hits.push({ file: rel, line: index + 1, pattern: 'email address' });
    }
  });
  return hits;
}

function scanForPii(dir, files, patterns = GENERIC_PATTERNS) {
  const hits = [];
  for (const rel of files) {
    hits.push(...scanText(rel, rel, patterns).map(hit => ({ ...hit, line: 0, pattern: `${hit.pattern} (in path)` })));
    hits.push(...scanText(rel, fs.readFileSync(path.join(dir, ...rel.split('/'))).toString('utf8'), patterns));
  }
  return hits;
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function prepareTarget(root, target) {
  if (!target) throw new Error('Give the target folder: node tools/export-public.cjs <new empty folder>');
  const resolved = path.resolve(target);
  const realRoot = fs.realpathSync(root);
  if (isInside(root, resolved) || isInside(realRoot, resolved)) throw new Error(`Target must be outside this repository: ${resolved}`);
  if (fs.existsSync(resolved)) {
    if (!fs.statSync(resolved).isDirectory()) throw new Error(`Target exists and is not a folder: ${resolved}`);
    if (fs.readdirSync(resolved).length) throw new Error(`Target folder is not empty: ${resolved}`);
  }
  // Also refuse when an existing parent resolves (through a junction or symlink) into the repository.
  let probe = resolved;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const realProbe = fs.realpathSync(probe);
  const realTarget = path.join(realProbe, path.relative(probe, resolved));
  if (isInside(realRoot, realTarget)) throw new Error(`Target must be outside this repository: ${resolved}`);
  return resolved;
}

// extraPatterns: [{ name, re }] added to the generic patterns (the CLI passes the private ones).
function exportPublic({ root = repoRoot, target, config, releaseFiles, extraPatterns = [] } = {}) {
  config = config || JSON.parse(fs.readFileSync(path.join(root, 'public-files.json'), 'utf8'));
  releaseFiles = releaseFiles || JSON.parse(fs.readFileSync(path.join(root, 'release-files.json'), 'utf8'));
  const destination = prepareTarget(root, target);
  const { files, problems } = selectFiles(root, config);
  problems.push(...checkSelection(files, releaseFiles));
  if (problems.length) throw new Error(`Export refused:\n- ${problems.join('\n- ')}`);
  fs.mkdirSync(destination, { recursive: true });
  for (const rel of files) {
    const to = path.join(destination, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(root, ...rel.split('/')), to, fs.constants.COPYFILE_EXCL);
  }
  const hits = scanForPii(destination, files, [...GENERIC_PATTERNS, ...extraPatterns]);
  return { target: destination, files, hits };
}

module.exports = { exportPublic, selectFiles, checkSelection, scanText, scanForPii, globToRegExp, prepareTarget, loadPrivatePatterns, GENERIC_PATTERNS };

if (require.main === module) {
  try {
    const extraPatterns = loadPrivatePatterns(repoRoot);
    const result = exportPublic({ target: process.argv[2], extraPatterns });
    for (const file of result.files) console.log(file);
    console.log(`\nCopied ${result.files.length} files to ${result.target}`);
    if (result.hits.length) {
      console.error(`\nPII check FAILED (${result.hits.length} hits). Fix the source files, delete the target folder, and export again:`);
      for (const hit of result.hits) console.error(`  ${hit.file}:${hit.line}  ${hit.pattern}`);
      process.exitCode = 1;
    } else {
      console.log('PII check passed (0 hits).');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
