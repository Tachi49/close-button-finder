// Real MV3 extension in an isolated Chromium profile. Counters exist only in this test's isolated world.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(root, 'screenshots'), { recursive: true });
const extension = path.resolve(process.env.KOKODA_EXTENSION_PATH || root);

(async () => {
  const server = http.createServer((_, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><style>body{height:3000px}.modal{position:absolute;top:200px;left:300px;width:300px;height:200px}.close{position:absolute;right:8px;top:8px;width:24px;height:24px}</style><div class="modal" role="dialog"><button class="close" aria-label="Close">×</button></div>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoda-cadence-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, { ...browserOptions(true), headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--disable-features=DisableLoadExtensionCommandLineSwitch', '--disable-background-networking', '--no-first-run'] });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).hostname;
    const page = context.pages()[0];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    const worlds = [];
    cdp.on('Runtime.executionContextCreated', ({ context }) => worlds.push(context));
    await cdp.send('Runtime.enable');
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('kokoda-finder-overlay .beacon').waitFor({ state: 'attached' });
    let world;
    for (const candidate of worlds.filter(item => !item.auxData?.isDefault)) {
      const result = await cdp.send('Runtime.evaluate', { contextId: candidate.id, expression: 'globalThis.chrome?.runtime?.id', returnByValue: true }).catch(() => null);
      if (result?.result?.value === id) world = candidate.id;
    }
    assert.ok(world);
    async function evaluate(expression) {
      const result = await cdp.send('Runtime.evaluate', { contextId: world, expression, returnByValue: true, awaitPromise: true });
      assert.equal(result.exceptionDetails, undefined);
      return result.result.value;
    }
    await evaluate(`globalThis.measure = { times: [], calls: 0 };
      const originalTake = KokodaShared.DetectionCadence.prototype.take;
      KokodaShared.DetectionCadence.prototype.take = function(now) {
        const result = originalTake.call(this, now); if (result) measure.times.push(now); return result;
      };
      const originalDetector = KokodaDetector;
      globalThis.KokodaDetector = { ...originalDetector, assess(element) { if (element.matches('button.close')) measure.calls++; return originalDetector.assess(element); } };`);
    const settings = await context.newPage();
    await settings.goto(`chrome-extension://${id}/options.html`);
    async function configure(base, moving) {
      for (const [key, value] of [['detectionRate', base], ['pointerDetectionRate', moving]]) {
        await settings.locator(`#${key}`).selectOption(String(value));
        await settings.waitForFunction(({ key, value }) => !document.getElementById(key).disabled &&
          chrome.storage.local.get(key).then(data => data[key] === value), { key, value });
      }
      await page.bringToFront();
      await page.waitForTimeout(300);
    }
    const results = [];
    for (const cpu of [1, 6]) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
      const cases = cpu === 1 ? [[1, 0, false], [2, 0, false], [5, 0, false], [10, 0, false],
        [1, 0, true], [1, 2, true], [1, 4, true], [1, 8, true], [1, 16, true], [10, 2, true],
        [1, 0, true, true], [1, 16, true, true]] : [[1, 0, true], [1, 16, true]];
      for (const [base, moving, move, highlight = false] of cases) {
        await configure(base, moving);
        await worker.evaluate(async highlight => {
          const tab = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
          const state = await readTabState(tab.id);
          if (state.highlight !== highlight) await toggleHighlight(tab);
        }, highlight);
        await page.waitForTimeout(250);
        if (move) await page.mouse.move(20, 20);
        await evaluate('measure = { times: [], calls: 0, started: performance.now() }');
        const until = Date.now() + 2200;
        let steps = 0;
        while (Date.now() < until) {
          if (move) await page.mouse.move(20 + (++steps % 80), 20);
          await page.waitForTimeout(20);
        }
        const data = await evaluate('({ ...measure, elapsed: performance.now() - measure.started })');
        const hz = move && moving ? moving : base;
        const minimumGap = data.times.length > 1 ? Math.min(...data.times.slice(1).map((time, i) => time - data.times[i])) : null;
        assert.ok(data.times.length > 0 && data.times.length <= Math.ceil(data.elapsed * hz / 1000) + 1);
        if (minimumGap !== null) assert.ok(minimumGap >= 1000 / hz - .1, `${hz}Hz cap bypassed: ${minimumGap}`);
        assert.equal(data.calls, data.times.length, 'one target must be assessed once per pass, not per pointer event');
        const result = { cpu, base, moving, move, highlight, pointerEvents: steps, passes: data.times.length, elapsedMs: Math.round(data.elapsed), minimumGapMs: minimumGap };
        results.push(result);
        console.log(JSON.stringify(result));
      }
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await configure(1, 0);
    // Scroll positioning remains responsive even though candidate selection is capped at 1 Hz.
    await page.evaluate(() => scrollTo(0, 80));
    await page.waitForFunction(() => {
      const button = document.querySelector('.close').getBoundingClientRect();
      const beacon = document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelector('.beacon');
      return beacon && Math.abs(parseFloat(beacon.style.top) - (button.top + button.height / 2)) < 1;
    }, null, { timeout: 600 });
    await page.evaluate(() => { const modal = document.createElement('div'); modal.className = 'modal'; modal.innerHTML = '<button class="close" aria-label="Close">×</button>'; document.body.append(modal); });
    await page.waitForFunction(() => document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelectorAll('.beacon').length === 2, null, { timeout: 1800 });
    await page.evaluate(() => document.querySelectorAll('.modal')[1].remove());
    await page.waitForFunction(() => document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelectorAll('.beacon').length === 1);
    await settings.reload();
    await settings.waitForFunction(() => !document.querySelector('#detectionRate').disabled);
    assert.equal(await settings.locator('#detectionRate').inputValue(), '1');
    assert.equal(await settings.locator('#pointerDetectionRate').inputValue(), '0');
    await settings.locator('#detectionSettings').screenshot({ path: path.join(root, 'screenshots', 'detection-settings.png') });
    await settings.locator('#enabled').click();
    await page.bringToFront();
    await page.locator('kokoda-finder-overlay').waitFor({ state: 'detached' });
    await evaluate('measure = { times: [], calls: 0 }');
    for (let i = 0; i < 20; i++) { await page.mouse.move(20 + i, 20); await page.waitForTimeout(60); }
    assert.equal((await evaluate('measure.calls')), 0, 'OFF left candidate work running');
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(root, 'screenshots', 'detection-cadence-results.json'), JSON.stringify({ version: JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'))).version, results, scrollFollow: true, dynamicAddition: true, offCleanup: true, errors }, null, 2));
    console.log('PASS actual MV3 cadence caps, pointer-disabled, lower movement override, scroll, dynamic DOM, persistence and OFF cleanup');
  } finally {
    await context?.close();
    await new Promise(resolve => server.close(resolve));
    if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('kokoda-cadence-')) fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
