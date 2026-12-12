// Diagnostic copies only: keep visual effects, measure JS phases and vary tracking cadence.
// Instrumented MV3 extensions are NOT the release package. Do not distribute dist/diagnostic-*.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
const source = path.resolve(process.env.KOKODA_EXTENSION_PATH || root);
assert.equal(JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'))).version, '2.3.0',
  'Historical 2.3.0 instrumentation: set KOKODA_EXTENSION_PATH to the unpacked 2.3.0 release. For current cadence use detection-cadence-e2e.cjs.');
const pointerTest = process.env.KOKODA_PROFILE_POINTER === '1';
const files = require('../release-files.json');
const metric = (data, name) => data.metrics.find(item => item.name === name)?.value || 0;
const round = n => Math.round(n * 100) / 100;
const percentile = values => [...values].sort((a, b) => a - b)[Math.floor(values.length * .95)] || 0;
function replaceOnce(text, old, next) {
  assert.equal(text.split(old).length, 2, `Diagnostic anchor missing or ambiguous: ${old.slice(0, 80)}`);
  return text.replace(old, next);
}

const instrumentation = `
globalThis.__kokodaStats = { active: false, timings: {} };
globalThis.__kokodaRecord = (name, started) => {
  const stats = globalThis.__kokodaStats;
  if (!stats.active) return;
  const elapsed = performance.now() - started;
  const item = stats.timings[name] ||= { calls: 0, ms: 0, maxMs: 0 };
  item.calls++; item.ms += elapsed; item.maxMs = Math.max(item.maxMs, elapsed);
};
`;

function prepare(period) {
  const target = fs.mkdtempSync(path.join(root, 'dist', 'diagnostic-breakdown-'));
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    fs.copyFileSync(path.join(source, file), path.join(target, file));
  }
  let content = fs.readFileSync(path.join(source, 'content.js'), 'utf8').replaceAll('\r\n', '\n');
  content = replaceOnce(content, 'trackingTimer = setInterval(requestUpdate, 100);', `trackingTimer = setInterval(requestUpdate, ${period});`);
  content = replaceOnce(content, '  function updateEffects() {', '  function updateEffects() {\n    const __updateStarted = performance.now();\n    try {');
  content = replaceOnce(content, '    const candidates = [];', '    const candidates = [];\n    const __selectionStarted = performance.now();');
  content = replaceOnce(content, '    const best = candidates.slice(0, MAX_EFFECTS);', '    const best = candidates.slice(0, MAX_EFFECTS);\n    __kokodaRecord("candidateSelection", __selectionStarted);');
  content = replaceOnce(content, '    updateAiming();\n  }\n\n  function requestUpdate()', '    updateAiming();\n    } finally { __kokodaRecord("updateEffects", __updateStarted); }\n  }\n\n  function requestUpdate()');
  fs.writeFileSync(path.join(target, 'content.js'), content);

  let chaos = fs.readFileSync(path.join(source, 'chaos.js'), 'utf8').replaceAll('\r\n', '\n');
  // Extract only creation-time layout decisions; preserve the order and number of random draws.
  const start = chaos.indexOf('      const compact = innerWidth < 720;', chaos.indexOf('    emitComment(text)'));
  const end = chaos.indexOf('      this.layer.append(comment);', start);
  assert.ok(start > 0 && end > start);
  const original = chaos.slice(start, end);
  const mathEnd = original.indexOf("      const comment = document.createElement('span');");
  assert.ok(mathEnd > 0);
  const layoutBody = original.slice(0, mathEnd).replace('if (!availableLanes.length) return;', 'if (!availableLanes.length) return null;') + `
      const duration = (4 + this.random() * 2).toFixed(2) + 's';
      const top = (32 + (lane + .5) * usableHeight / lanes + (this.random() - .5) * 12) + 'px';
      const ink = ['#ffffff', '#fff36a', '#8fffea', '#ffb9e8', '#c9e5ff'][Math.floor(this.random() * 5)];
      const delay = (-(this.random() * 1.6).toFixed(2)) + 's';
      return { size, lane, lanes, duration, top, ink, delay };
`;
  chaos = chaos.slice(0, start) + `      const layout = this.diagnosticLayout();
      if (!layout) return;
      const comment = document.createElement('span');
      comment.className = 'danmaku';
      comment.textContent = text;
      comment.style.setProperty('--lane', String(layout.lane));
      comment.style.setProperty('--lanes', String(layout.lanes));
      comment.style.setProperty('--duration', layout.duration);
      comment.style.setProperty('--size', layout.size + 'px');
      comment.style.top = layout.top;
      comment.style.setProperty('--ink', layout.ink);
      comment.style.animationDelay = layout.delay;
` + chaos.slice(end);
  chaos = replaceOnce(chaos, '    emitComment(text) {', `    diagnosticLayout() {\n${layoutBody}    }\n\n    emitComment(text) {`);
  chaos += `
for (const name of ['diagnosticLayout', 'pick', 'emitComment']) {
  const original = KokodaChaos.ChaosController.prototype[name];
  KokodaChaos.ChaosController.prototype[name] = function(...args) {
    const started = performance.now();
    try { return original.apply(this, args); } finally { __kokodaRecord(name, started); }
  };
}
`;
  fs.writeFileSync(path.join(target, 'chaos.js'), instrumentation + chaos);
  return target;
}

function fixture(dense) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font-family:sans-serif}.modal{position:fixed;top:110px;width:180px;height:130px;background:#eef;border:1px solid #889}.modal button{position:absolute;right:6px;top:6px;width:24px;height:24px}#probe{position:fixed;left:12px;top:12px;width:130px;height:40px;z-index:5}main{padding-top:1100px}section{height:50px}</style></head><body><button id="probe">Input probe</button>
  ${Array.from({ length: 5 }, (_, i) => `<aside class="modal" style="left:${30 + i * 260}px"><button aria-label="Close">×</button></aside>`).join('')}
  <main>${Array.from({ length: dense ? 1000 : 200 }, (_, i) => `<section><div><span>Article ${i}</span></div><p>A × B is ordinary text.</p>${dense ? '<button aria-label="Close">×</button>' : ''}</section>`).join('')}</main></body></html>`;
}

(async () => {
  const hash = crypto.createHash('sha256');
  for (const file of files) hash.update(file).update('\0').update(fs.readFileSync(path.join(source, file)));
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(root, 'screenshots'), { recursive: true });
  const copies = new Map([100, 500].map(period => [period, prepare(period)]));
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(fixture(req.url.includes('dense'))); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const results = [], errors = [];
  let browserVersion;
  try {
    // Sequential runs only. Reverse variant order on the second pass to expose warm-up variance.
    for (const pass of [1, 2]) for (const period of pass === 1 ? [100, 500] : [500, 100]) {
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoda-breakdown-'));
      let context;
      try {
        context = await chromium.launchPersistentContext(profile, { ...browserOptions(true), headless: true, viewport: { width: 1440, height: 900 },
          args: [`--disable-extensions-except=${copies.get(period)}`, `--load-extension=${copies.get(period)}`, '--disable-features=DisableLoadExtensionCommandLineSwitch', '--disable-background-networking', '--no-first-run'] });
        browserVersion = context.browser().version();
        const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
        const extensionId = new URL(worker.url()).hostname;
        const page = context.pages()[0];
        page.on('pageerror', e => errors.push(e.message));
        const cdp = await context.newCDPSession(page);
        const worlds = new Map();
        cdp.on('Runtime.executionContextCreated', ({ context: world }) => worlds.set(world.id, world));
        cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) => worlds.delete(executionContextId));
        cdp.on('Runtime.executionContextsCleared', () => worlds.clear());
        await cdp.send('Runtime.enable');
        await cdp.send('Performance.enable');
        for (const rate of pointerTest ? [6] : [1, 6]) for (const dense of [false, true]) for (const mode of pointerTest ? ['highlight'] : ['normal', 'highlight']) {
          await cdp.send('Emulation.setCPUThrottlingRate', { rate });
          await worker.evaluate(async () => { await setGlobalEnabled(false); await setChaosSetting({ barrageAmount: 180, barrageMode: 'continuous', commentsEnabled: true }); await setGlobalEnabled(true); });
          await page.goto(`http://127.0.0.1:${server.address().port}/${dense ? 'dense' : 'ordinary'}`);
          await page.locator('kokoda-finder-overlay .beacon').first().waitFor({ state: 'attached' });
          await page.waitForTimeout(1000);
          let worldId;
          for (const world of worlds.values()) {
            if (world.auxData?.isDefault) continue;
            const r = await cdp.send('Runtime.evaluate', { contextId: world.id, expression: 'globalThis.chrome?.runtime?.id', returnByValue: true }).catch(() => null);
            if (r?.result?.value === extensionId) { worldId = world.id; break; }
          }
          assert.ok(worldId, 'Missing extension isolated world');
          const isolated = async expression => {
            const response = await cdp.send('Runtime.evaluate', { contextId: worldId, expression, returnByValue: true });
            assert.ok(!response.exceptionDetails, JSON.stringify(response.exceptionDetails));
            return response.result.value;
          };
          await isolated('globalThis.__kokodaStats = { active: true, timings: {} }; true');
          await page.evaluate(() => {
            const s = globalThis.probe = { active: true, frames: [], clicks: 0, maxComments: 0, pointerMoves: 0 };
            document.querySelector('#probe').onclick = () => s.clicks++;
            document.addEventListener('pointermove', () => s.pointerMoves++);
            let previous;
            function frame(now) { if (!s.active) return; if (previous) s.frames.push(now - previous); previous = now; requestAnimationFrame(frame); }
            requestAnimationFrame(frame);
            s.timer = setInterval(() => { s.maxComments = Math.max(s.maxComments, document.querySelector('kokoda-finder-chaos')?.shadowRoot.querySelectorAll('.danmaku').length || 0); }, 250);
          });
          const before = await cdp.send('Performance.getMetrics');
          const started = Date.now();
          if (mode === 'highlight') {
            await page.bringToFront();
            await worker.evaluate(async () => toggleHighlight((await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]));
            await page.locator('kokoda-finder-chaos .danmaku').first().waitFor({ state: 'attached' });
          }
          for (let i = 0; i < 5; i++) {
            if (pointerTest) {
              for (let step = 0; step < 20; step++) {
                await page.waitForTimeout(40);
                await page.mouse.move(250 + step * 10, 500 + i * 5);
              }
            } else await page.waitForTimeout(1000);
            await page.mouse.click(60, 30);
          }
          const elapsedMs = Date.now() - started;
          const after = await cdp.send('Performance.getMetrics');
          const timings = await isolated('globalThis.__kokodaStats.active = false; globalThis.__kokodaStats.timings');
          const sample = await page.evaluate(() => { probe.active = false; clearInterval(probe.timer); return probe; });
          assert.equal(sample.clicks, 5); assert.ok(sample.maxComments <= 180);
          for (const item of Object.values(timings)) { item.percent = round(100 * item.ms / elapsedMs); item.ms = round(item.ms); item.maxMs = round(item.maxMs); }
          const result = { pass, period, rate, page: dense ? 'dense' : 'ordinary', mode, elapsedMs, timings,
            taskPercent: round(100000 * (metric(after, 'TaskDuration') - metric(before, 'TaskDuration')) / elapsedMs),
            scriptMs: round(1000 * (metric(after, 'ScriptDuration') - metric(before, 'ScriptDuration'))),
            styleMs: round(1000 * (metric(after, 'RecalcStyleDuration') - metric(before, 'RecalcStyleDuration'))),
            layoutMs: round(1000 * (metric(after, 'LayoutDuration') - metric(before, 'LayoutDuration'))),
            frameP95Ms: round(percentile(sample.frames)), maxComments: sample.maxComments, clicks: sample.clicks, pointerMoves: sample.pointerMoves };
          results.push(result); console.log(JSON.stringify(result));
          await worker.evaluate(() => setGlobalEnabled(false));
          await page.locator('kokoda-finder-overlay').waitFor({ state: 'detached' });
          assert.equal(await page.locator('kokoda-finder-ui,kokoda-finder-chaos').count(), 0);
        }
      } finally {
        await context?.close();
        const resolved = fs.realpathSync(profile), relative = path.relative(fs.realpathSync(os.tmpdir()), resolved);
        if (!relative.startsWith('kokoda-breakdown-') || relative.includes(path.sep)) throw new Error('Unsafe temporary profile');
        fs.rmSync(resolved, { recursive: true, force: true });
      }
    }
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(root, 'screenshots', `performance-breakdown-2.3.0${pointerTest ? '-pointer' : ''}.json`), JSON.stringify({ date: new Date().toISOString(), browserVersion, sourceReleaseHash: hash.digest('hex'), instrumented: true, pointerTest,
      notes: 'Nested wall-time timers include instrumentation overhead and synchronous browser work. updateEffects includes candidateSelection; emitComment includes diagnosticLayout. Do not sum nested measurements. Pure layout includes random size/position/color/duration and lane selection; pick includes random word selection. Deferred rendering is not counted inside JS methods. Variants change position/aim tracking too; stationary fixture only, not a deployable fix.', results, errors }, null, 2) + '\n');
  } finally { await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
