// Actual MV3 APIs and trusted input; isolated-world counters are test instrumentation, never shipped.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
const extension = path.resolve(process.env.KOKODA_EXTENSION_PATH || root);
const rounds = Number(process.env.KOKODA_ENDURANCE_ROUNDS || 60);
assert.ok(Number.isInteger(rounds) && rounds >= 6 && rounds <= 300);
const dwell = Number(process.env.KOKODA_ENDURANCE_DWELL_MS || 0);
assert.ok(Number.isInteger(dwell) && dwell >= 0 && dwell <= 10000);
const metric = (result, name) => result.metrics.find(item => item.name === name)?.value || 0;
const fixture = `<!doctype html><meta charset="utf-8"><title>Local lifecycle fixture</title>
<style>body{margin:0;font-family:sans-serif} .modal{position:absolute;left:500px;top:180px;width:320px;height:200px;background:#ffe} .close{position:absolute;right:8px;top:8px;width:28px;height:28px}#target{display:block;position:absolute;left:50px;top:210px;width:270px;height:140px;background:#def}#probe{position:absolute;left:50px;top:90px}</style>
<button id="probe">Page input</button><div id="slot"><section class="modal"><button class="close" aria-label="Close">×</button></section></div><a id="target" href="#activated">Selection link</a>
<script>window.counts={probe:0,links:0,closed:0};document.addEventListener('click',event=>{if(event.target.id==='probe')counts.probe++;if(event.target.id==='target'){counts.links++;event.preventDefault()}if(event.target.matches('.close')){counts.closed++;event.target.parentElement.remove()}})</script>`;

function installCounters() {
  const pending = { timeouts: new Set(), intervals: new Set(), frames: new Set(), observers: new Set() };
  let callbacks = 0, assessments = 0;
  const native = { setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame, cancelAnimationFrame };
  for (const [name, clear, bucket, once] of [
    ['setTimeout', 'clearTimeout', 'timeouts', true],
    ['setInterval', 'clearInterval', 'intervals', false],
    ['requestAnimationFrame', 'cancelAnimationFrame', 'frames', true]
  ]) {
    globalThis[name] = (callback, ...args) => {
      assertFunction(callback);
      const id = Reflect.apply(native[name], globalThis, [(...values) => {
        if (once) pending[bucket].delete(id);
        callbacks++;
        return callback(...values);
      }, ...args]);
      pending[bucket].add(id);
      return id;
    };
    globalThis[clear] = id => {
      // Timeout and interval IDs share a native namespace.
      if (bucket === 'frames') pending.frames.delete(id);
      else { pending.timeouts.delete(id); pending.intervals.delete(id); }
      return Reflect.apply(native[clear], globalThis, [id]);
    };
  }
  function assertFunction(callback) { if (typeof callback !== 'function') throw new Error('Unexpected non-function timer'); }
  const Observer = MutationObserver;
  globalThis.MutationObserver = class extends Observer {
    constructor(callback) { super((...args) => { callbacks++; callback(...args); }); }
    observe(...args) { const result = super.observe(...args); pending.observers.add(this); return result; }
    disconnect() { pending.observers.delete(this); return super.disconnect(); }
  };
  // Track only long-lived event targets. Do not retain removed UI elements in the measurement code.
  const listeners = [];
  const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener;
  const capture = options => typeof options === 'boolean' ? options : !!options?.capture;
  const tracked = target => target === document || target === window || target instanceof MediaQueryList;
  EventTarget.prototype.addEventListener = function(type, callback, options) {
    if (tracked(this) && callback && !listeners.some(item => item.target === this && item.type === type && item.callback === callback && item.capture === capture(options))) {
      listeners.push({ target: this, type, callback, capture: capture(options) });
    }
    return add.call(this, type, callback, options);
  };
  EventTarget.prototype.removeEventListener = function(type, callback, options) {
    const index = listeners.findIndex(item => item.target === this && item.type === type && item.callback === callback && item.capture === capture(options));
    if (index >= 0) listeners.splice(index, 1);
    return remove.call(this, type, callback, options);
  };
  const detector = KokodaDetector;
  globalThis.KokodaDetector = { ...detector, assess(element) { assessments++; return detector.assess(element); } };
  globalThis.lifecycleStats = () => ({ ...Object.fromEntries(Object.entries(pending).map(([key, set]) => [key, set.size])), listeners: listeners.length, callbacks, assessments });
}

(async () => {
  const server = http.createServer((_, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(fixture);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoda-lifecycle-'));
  let context;
  const started = Date.now();
  try {
    context = await chromium.launchPersistentContext(profile, { ...browserOptions(true), headless: true, viewport: { width: 1440, height: 900 },
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--disable-features=DisableLoadExtensionCommandLineSwitch', '--disable-background-networking', '--no-first-run'] });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).hostname;
    const page = context.pages()[0];
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await worker.evaluate(() => setGlobalEnabled(false));
    const cdp = await context.newCDPSession(page);
    const worlds = [];
    cdp.on('Runtime.executionContextCreated', ({ context }) => worlds.push(context));
    await cdp.send('Runtime.enable');
    await cdp.send('Performance.enable');
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForTimeout(300);
    let world;
    for (const candidate of worlds.filter(item => !item.auxData?.isDefault)) {
      const result = await cdp.send('Runtime.evaluate', { contextId: candidate.id, expression: 'globalThis.chrome?.runtime?.id', returnByValue: true }).catch(() => null);
      if (result?.result?.value === id) world = candidate.id;
    }
    assert.ok(world, 'Actual extension world unavailable');
    async function isolated(expression) {
      const result = await cdp.send('Runtime.evaluate', { contextId: world, expression, returnByValue: true, awaitPromise: true });
      assert.equal(result.exceptionDetails, undefined);
      return result.result.value;
    }
    await isolated(`(${installCounters.toString()})()`);
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
    async function toggle() { await worker.evaluate(async id => toggleHighlight(await chrome.tabs.get(id)), tabId); }
    const ui = selector => page.locator(`kokoda-finder-ui ${selector}`);
    async function makeClose() {
      await ui('[data-action="create"]').click();
      await page.mouse.click(65, 225);
      await ui('.picker-panel .primary').click();
      await ui('.generated-close').waitFor();
      assert.equal(await page.evaluate(() => counts.links), 0, 'picker leaked a link click');
    }
    async function offSnapshot(round) {
      await page.locator('kokoda-finder-overlay,kokoda-finder-ui,kokoda-finder-chaos').waitFor({ state: 'detached' });
      await page.waitForTimeout(180);
      const state = await isolated('lifecycleStats()');
      for (const key of ['timeouts', 'intervals', 'frames', 'observers', 'listeners']) assert.equal(state[key], 0, `${key} remained after round ${round}`);
      assert.equal(await page.locator('[data-kokoda-cbf-hidden]').count(), 0);
      await cdp.send('HeapProfiler.collectGarbage');
      const metrics = await cdp.send('Performance.getMetrics');
      return { round, ...state, heapBytes: metric(metrics, 'JSHeapUsedSize'), ...(await cdp.send('Memory.getDOMCounters')) };
    }
    async function idle(mode) {
      const before = await cdp.send('Performance.getMetrics');
      const beforeStats = await isolated('lifecycleStats()');
      const start = Date.now();
      await page.waitForTimeout(2000);
      const after = await cdp.send('Performance.getMetrics');
      const afterStats = await isolated('lifecycleStats()');
      const result = { mode, taskPercent: 100 * (metric(after, 'TaskDuration') - metric(before, 'TaskDuration')) / ((Date.now() - start) / 1000), callbacks: afterStats.callbacks - beforeStats.callbacks, assessments: afterStats.assessments - beforeStats.assessments, live: afterStats };
      if (mode.startsWith('off')) { assert.equal(result.callbacks, 0); assert.equal(result.assessments, 0); }
      return result;
    }
    const snapshots = [await offSnapshot(0)], idles = [await idle('off-before')];
    await worker.evaluate(() => setGlobalEnabled(true));
    await page.locator('kokoda-finder-overlay .beacon').waitFor({ state: 'attached' });
    idles.push(await idle('normal-before'));
    await worker.evaluate(() => setGlobalEnabled(false));

    for (let index = 0; index < rounds; index++) {
      const level = index % 3 + 1;
      const recovery = Math.floor(index / 3) % 3;
      await worker.evaluate(async level => { await setManualLevel(level); await setChaosSetting({ barrageAmount: 180 }); await setGlobalEnabled(true); }, level);
      await toggle();
      await ui('[data-action="create"]').waitFor();
      if (dwell) await page.waitForTimeout(dwell);
      if (index % 5 === 0) {
        await ui('[data-action="create"]').click();
        await page.keyboard.press('Escape');
        await ui('.picker-panel').waitFor({ state: 'detached' });
        await page.locator('#probe').click();
      }
      await makeClose();
      await ui('.generated-close').click();
      assert.ok(await page.locator('#target').getAttribute('data-kokoda-cbf-hidden'));
      await page.evaluate(index => { document.querySelector('#target').style.borderRadius = `${index % 10}px`; }, index);
      if (recovery === 0) {
        await ui('[data-action="end"]').click();
        await page.locator('kokoda-finder-ui').waitFor({ state: 'detached' });
        assert.ok(await page.locator('#target').getAttribute('data-kokoda-cbf-hidden'));
        await worker.evaluate(id => chrome.tabs.sendMessage(id, { type: 'UNDO_MANUAL_HIDE' }, { frameId: 0 }), tabId);
      } else if (recovery === 1) {
        await ui('[data-action="undo"]').click();
        // Leave another generated button unused: highlight OFF must remove it.
        await makeClose();
        await ui('[data-action="end"]').click();
        await page.locator('kokoda-finder-ui').waitFor({ state: 'detached' });
      } else {
        await worker.evaluate(() => setGlobalEnabled(false));
        await page.locator('kokoda-finder-ui').waitFor({ state: 'detached' });
      }
      assert.equal(await page.locator('#target').getAttribute('data-kokoda-cbf-hidden'), null);
      assert.equal(await page.locator('#target').evaluate(element => element.style.borderRadius), `${index % 10}px`, 'Undo overwrote site styling');
      // A real close remains clickable through normal/highlight decoration.
      await page.locator('.close').click();
      assert.equal(await page.locator('.modal').count(), 0);
      await worker.evaluate(() => setGlobalEnabled(false));
      await page.evaluate(() => { document.querySelector('#slot').innerHTML = '<section class="modal"><button class="close" aria-label="Close">×</button></section>'; });
      const state = await isolated('lifecycleStats()');
      for (const key of ['timeouts', 'intervals', 'frames', 'observers', 'listeners']) assert.equal(state[key], 0, `${key} leaked in round ${index + 1}`);
      if ((index + 1) % 10 === 0) {
        const snapshot = await offSnapshot(index + 1);
        snapshots.push(snapshot);
        console.log(JSON.stringify(snapshot));
      }
    }
    idles.push(await idle('off-after'));
    await worker.evaluate(() => setGlobalEnabled(true));
    await page.locator('kokoda-finder-overlay .beacon').waitFor({ state: 'attached' });
    idles.push(await idle('normal-after'));
    const live = idles.at(-1).live;
    assert.equal(live.observers, idles[1].live.observers);
    assert.equal(live.listeners, idles[1].live.listeners);
    await worker.evaluate(() => setGlobalEnabled(false));
    await offSnapshot(rounds);
    const counts = await page.evaluate(() => window.counts);
    assert.equal(counts.closed, rounds);
    assert.equal(counts.probe, Math.ceil(rounds / 5));
    assert.equal(counts.links, 0);
    assert.deepEqual(errors, []);
    // After warm-up, collectable DOM/listener counts must not keep accumulating.
    const warm = snapshots.find(item => item.round === 10);
    const last = snapshots.at(-1);
    if (warm) {
      assert.ok(last.nodes <= warm.nodes + 10, 'DOM nodes grew after repeated cleanup and forced GC');
      assert.ok(last.jsEventListeners <= warm.jsEventListeners + 5, 'DOM listeners accumulated');
    }
    const sourceHash = crypto.createHash('sha256');
    for (const file of require('../release-files.json')) sourceHash.update(file).update('\0').update(fs.readFileSync(path.join(extension, file)));
    const report = { date: new Date().toISOString(), version: JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'))).version, releaseFilesSha256: sourceHash.digest('hex'), browser: context.browser()?.version(), rounds, dwellMs: dwell, elapsedMs: Date.now() - started, counts, snapshots, idles, errors,
      instrumentation: 'Runtime wrappers in actual extension isolated world, installed while OFF; pending timers, rAF, MutationObserver and document/window/MediaQueryList listeners counted. Not part of the distribution. GC forced only at checkpoints. Heap and idle task metrics include measurement overhead.',
      limitation: 'One document, top frame, short-session stress test, not a multi-hour leak proof. Toolbar activation and context-menu Undo use worker/API paths; generated buttons and end/Undo/Escape use trusted input.' };
    fs.mkdirSync(path.join(root, 'screenshots'), { recursive: true });
    fs.writeFileSync(path.join(root, 'screenshots', `lifecycle-${report.version}${dwell ? '-settled' : ''}.json`), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed: true, rounds, counts, idles, errors }, null, 2));
  } finally {
    await context?.close();
    await new Promise(resolve => server.close(resolve));
    const resolved = fs.realpathSync(profile), relative = path.relative(fs.realpathSync(os.tmpdir()), resolved);
    if (!relative.startsWith('kokoda-lifecycle-') || relative.includes(path.sep)) throw new Error('Unsafe profile cleanup');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
