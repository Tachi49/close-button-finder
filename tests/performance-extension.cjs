// Real MV3 extension benchmark. CPU throttling is not a low-end GPU/RAM emulator.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
const extensionRoot = path.resolve(process.env.KOKODA_EXTENSION_PATH || root);
const metric = (result, name) => result.metrics.find(item => item.name === name)?.value || 0;
const round = value => Math.round(value * 100) / 100;
const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] || 0;

function fixture(dense) {
  const filler = Array.from({ length: dense ? 1000 : 200 }, (_, i) =>
    `<section><div><span>Article ${i}</span></div><p>A × B is ordinary text.</p>${dense ? '<button aria-label="Close">×</button>' : ''}</section>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Local performance fixture</title>
  <style>body{margin:0;font-family:sans-serif}.modal{position:fixed;top:110px;width:180px;height:130px;background:#eef;border:1px solid #889}.modal button{position:absolute;right:6px;top:6px;width:24px;height:24px}#probe{position:fixed;left:12px;top:12px;width:130px;height:40px;z-index:5}main{padding-top:1100px}section{height:50px}</style></head><body>
  <button id="probe">Input probe</button>${Array.from({ length: 5 }, (_, i) => `<aside class="modal" style="left:${30 + i * 260}px"><button aria-label="Close">×</button></aside>`).join('')}
  <main>${filler}</main></body></html>`;
}

(async () => {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(fixture(req.url.includes('dense'))); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoda-performance-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, { ...browserOptions(true), headless: true,
      viewport: { width: 1440, height: 900 }, args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`, '--disable-features=DisableLoadExtensionCommandLineSwitch', '--disable-background-networking', '--no-first-run'] });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = context.pages()[0];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const results = [];
    const standardScenarios = [
      { name: 'off', enabled: false },
      { name: 'normal', enabled: true },
      { name: 'manual-medium', enabled: true, density: 'medium' },
      { name: 'manual-festival', enabled: true, density: 'festival' }
    ];
    const focus = process.env.KOKODA_PERF_FOCUS === '1';
    const repetitions = Number(process.env.KOKODA_PERF_REPETITIONS || 1);
    assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 5);
    let scenarios = focus ? [
      ...standardScenarios.slice(0, 2),
      { name: 'manual-level-1', enabled: true, density: 'medium', level: 1 },
      { name: 'manual-level-2', enabled: true, density: 'medium', level: 2 }
    ] : process.env.KOKODA_PERF_AMOUNTS === '1' ? [
      ...standardScenarios.slice(0, 2),
      ...[0, 24, 96, 180].map(amount => ({ name: `manual-amount-${amount}`, enabled: true, amount }))
    ] : process.env.KOKODA_PERF_RELIEF === '1' ? [
      { name: 'manual-level-1', enabled: true, density: 'medium', level: 1 },
      { name: 'manual-level-2', enabled: true, density: 'medium', level: 2 },
      { name: 'manual-quiet', enabled: true, density: 'festival', quiet: true },
      { name: 'manual-reduced-motion', enabled: true, density: 'festival', reduced: true }
    ] : standardScenarios;
    if (process.env.KOKODA_PERF_MODES) {
      const modes = process.env.KOKODA_PERF_MODES.split(',');
      assert.ok(modes.every(mode => scenarios.some(scenario => scenario.name === mode)));
      scenarios = scenarios.filter(scenario => modes.includes(scenario.name));
    }
    if (process.env.KOKODA_PERF_REVERSE === '1') scenarios = [...scenarios].reverse();
    const rates = (process.env.KOKODA_PERF_RATES || '1,4,6').split(',').map(Number);
    assert.ok(rates.length && rates.every(rate => Number.isFinite(rate) && rate >= 1 && rate <= 20));
    const tag = process.env.KOKODA_PERF_TAG;
    if (tag) assert.match(tag, /^[a-z0-9-]{1,48}$/);
    const version = await worker.evaluate(() => chrome.runtime.getManifest().version);
    const sourceHash = crypto.createHash('sha256');
    for (const file of require('../release-files.json')) sourceHash.update(file).update('\0').update(fs.readFileSync(path.join(extensionRoot, file)));
    const pages = process.env.KOKODA_PERF_ORDINARY_ONLY === '1' ? [false] : [false, true];
    for (let repeat = 0; repeat < repetitions; repeat++) for (const dense of pages) for (const rate of rates) for (const scenario of (repeat % 2 ? [...scenarios].reverse() : scenarios)) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate });
      await page.emulateMedia({ reducedMotion: scenario.reduced ? 'reduce' : 'no-preference' });
      await worker.evaluate(async ({ enabled, density, level, amount }) => {
        await setGlobalEnabled(false);
        await setManualLevel(level || 3);
        await setChaosSetting({ commentsEnabled: true, ...(amount === undefined ? { barrageDensity: density || 'medium' } : { barrageAmount: amount }), barrageMode: 'continuous' });
        if (enabled) await setGlobalEnabled(true);
      }, scenario);
      if (scenario.amount !== undefined) assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('barrageAmount')).barrageAmount), scenario.amount);
      await page.goto(`http://127.0.0.1:${server.address().port}/${dense ? 'dense' : 'ordinary'}`);
      await page.waitForTimeout(1000);
      if (scenario.enabled) {
        await page.locator('kokoda-finder-overlay .beacon').first().waitFor({ state: 'attached' });
        await page.waitForFunction(() => {
          const ring = document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelector('.ring');
          return ring && getComputedStyle(ring).borderTopStyle === 'solid';
        });
      }
      await page.evaluate(() => {
        const data = window.perfSample = { frames: [], slowFrames: [], longTasks: [], inputDelays: [], nextFrameDelays: [], startedAt: performance.now(), readyAtMs: null, maxComments: 0, maxOwnNodes: 0, clicks: 0, active: true };
        new PerformanceObserver(list => data.longTasks.push(...list.getEntries().map(entry => entry.duration))).observe({ type: 'longtask' });
        document.querySelector('#probe').addEventListener('pointerdown', event => {
          data.inputDelays.push(performance.now() - event.timeStamp);
          requestAnimationFrame(() => data.nextFrameDelays.push(performance.now() - event.timeStamp));
        });
        document.querySelector('#probe').addEventListener('click', () => { data.clicks++; });
        let previous = 0;
        function frame(now) {
          if (!data.active) return;
          if (previous) {
            const gap = now - previous;
            data.frames.push(gap);
            if (gap > 50) data.slowFrames.push({ gapMs: gap, atMs: performance.now() - data.startedAt });
          }
          previous = now;
          requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
        data.timer = setInterval(() => {
          const hosts = [...document.querySelectorAll('kokoda-finder-overlay,kokoda-finder-ui,kokoda-finder-chaos')];
          data.maxOwnNodes = Math.max(data.maxOwnNodes, hosts.reduce((n, host) => n + 1 + (host.shadowRoot?.querySelectorAll('*').length || 0), 0));
          data.maxComments = Math.max(data.maxComments, document.querySelector('kokoda-finder-chaos')?.shadowRoot.querySelectorAll('.danmaku').length || 0);
        }, 250);
      });
      const before = await cdp.send('Performance.getMetrics');
      const start = Date.now();
      if (scenario.density || scenario.amount !== undefined) {
        await page.bringToFront();
        await worker.evaluate(async () => { await toggleHighlight((await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]); });
        await page.locator('kokoda-finder-ui .action-bar').waitFor({ state: 'attached' });
        if (!scenario.level) await page.locator('kokoda-finder-chaos').waitFor({ state: 'attached' });
        if (scenario.quiet) {
          await page.locator('kokoda-finder-ui [data-action="quiet"]').click();
          await page.locator('kokoda-finder-overlay[data-quiet]').waitFor({ state: 'attached' });
        }
      }
      if (focus) await page.evaluate(() => { perfSample.readyAtMs = performance.now() - perfSample.startedAt; });
      const clicks = focus ? 20 : 5;
      for (let i = 0; i < clicks; i++) {
        // Vary the phase relative to periodic work and include pointer movement.
        await page.waitForTimeout(focus ? 275 + i % 5 * 31 : 1000);
        if (focus) await page.mouse.move(300 + i * 3, 60, { steps: 4 });
        await page.mouse.click(60, 30);
      }
      const elapsed = Date.now() - start;
      const after = await cdp.send('Performance.getMetrics');
      const sample = await page.evaluate(() => { const data = window.perfSample; data.active = false; clearInterval(data.timer); return data; });
      assert.equal(sample.clicks, clicks, 'Decorations intercepted input');
      const commentLimit = scenario.amount ?? (scenario.density === 'festival' ? 180 : scenario.density ? 96 : 0);
      assert.ok(sample.maxComments <= commentLimit, 'Comment budget exceeded');
      const result = { repeat: repeat + 1, page: dense ? '1000-offscreen-candidates' : 'ordinary', rate, mode: scenario.name,
        amount: scenario.amount, clicks: sample.clicks,
        elapsedMs: elapsed, mainThreadTaskPercent: round(100 * (metric(after, 'TaskDuration') - metric(before, 'TaskDuration')) / (elapsed / 1000)),
        frameP95Ms: round(percentile(sample.frames, .95)), framesOver50ms: sample.frames.filter(value => value > 50).length,
        frameCount: sample.frames.length, longTasks: sample.longTasks.length, longestTaskMs: round(Math.max(0, ...sample.longTasks)),
        frameMaxMs: round(Math.max(0, ...sample.frames)),
        slowFrames: sample.slowFrames, readyAtMs: sample.readyAtMs,
        inputDelayP95Ms: round(percentile(sample.inputDelays, .95)),
        nextFrameDelayMaxMs: round(Math.max(0, ...sample.nextFrameDelays)),
        scriptMs: round(1000 * (metric(after, 'ScriptDuration') - metric(before, 'ScriptDuration'))),
        layoutMs: round(1000 * (metric(after, 'LayoutDuration') - metric(before, 'LayoutDuration'))),
        styleMs: round(1000 * (metric(after, 'RecalcStyleDuration') - metric(before, 'RecalcStyleDuration'))),
        inputDelayMaxMs: round(Math.max(0, ...sample.inputDelays)), maxComments: sample.maxComments, maxOwnNodes: sample.maxOwnNodes };
      results.push(result);
      console.log(JSON.stringify(result));
      await worker.evaluate(() => setGlobalEnabled(false));
      await page.locator('kokoda-finder-overlay').waitFor({ state: 'detached' });
      assert.equal(await page.locator('kokoda-finder-chaos,kokoda-finder-ui').count(), 0, 'OFF left extension UI behind');
    }
    assert.deepEqual(errors, []);
    const report = { date: new Date().toISOString(), version, releaseFilesSha256: sourceHash.digest('hex'), browser: context.browser()?.version(), viewport: '1440x900', sample: focus ? '20 real pointer clicks with varying phase and movement per trial, including manual entry; alternate mode order on repeat' : 'five real pointer clicks over >=5s including manual entry peak', notes: 'Headless CPU throttling only; not calibrated to a device. GPU, RAM pressure, thermal throttling, full browser UI and startup scan are not benchmarked. Probe overhead is present in every mode. Main-thread percentage is not whole-device CPU usage. Next-frame delay ends at rAF callback, not presentation or INP.', results, errors, cleanupPassed: true };
    fs.mkdirSync(path.join(root, 'screenshots'), { recursive: true });
    fs.writeFileSync(path.join(root, 'screenshots', tag ? `performance-${version}-${tag}.json` : process.env.KOKODA_PERF_RELIEF === '1' ? 'performance-relief.json' : 'performance-extension.json'), JSON.stringify(report, null, 2) + '\n');
  } finally {
    await context?.close();
    await new Promise(resolve => server.close(resolve));
    const resolved = fs.realpathSync(profile);
    const relative = path.relative(fs.realpathSync(os.tmpdir()), resolved);
    if (!relative.startsWith('kokoda-performance-') || relative.includes(path.sep)) throw new Error('Unsafe profile path');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
