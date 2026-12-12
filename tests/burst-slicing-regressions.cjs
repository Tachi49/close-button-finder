// Production chaos.js / content.js DOM in isolated Chrome; extension transport is mocked by preview-bootstrap.
// An event's initial comments are added in 100 ms slices instead of one frame. The total must equal
// the old single batch, the per-second limit must hold while the stream runs, and ending the
// highlight (OFF, quiet, selection, hidden page, reduced motion) during the slices must leave no
// new comments.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
const preview = path.join(__dirname, 'preview.html');
(async () => {
  if (!fs.existsSync(preview)) throw new Error('tests/preview.html is missing; run tests/capture-preview.cjs first (npm run test:browser does)');
  const browser = await chromium.launch({ ...browserOptions(), headless: true });
  const errors = [];
  const results = {};
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(pathToFileURL(preview).href);
    await page.locator('kokoda-finder-overlay .beacon').first().waitFor({ state: 'attached' });

    // Old single batch = the capacity of one emitBatch() call on an empty layer:
    // min(burst, peak maximum, peak per second). The 100 ms stream is stubbed out to isolate the slices.
    results.totals = [];
    for (const [amount, kind] of [[24, 'found'], [96, 'found'], [180, 'found'], [96, 'success'], [96, 'undo'], [1, 'found'], [7, 'created']]) {
      const sample = await page.evaluate(async ({ amount, kind }) => {
        const c = new KokodaChaos.ChaosController();
        c.start({ barrageAmount: amount, barrageMode: 'burst' });
        c.tick = () => {};
        const budget = KokodaShared.barrageBudget(amount);
        const requested = kind === 'undo' ? Math.ceil(budget.burst / 2) : budget.burst;
        const expected = Math.min(requested, budget.peakMaximum, budget.peakPerSecond);
        const started = performance.now();
        c.event(kind);
        const first = c.comments.size;
        const times = [];
        let last = first;
        while (performance.now() - started < 500) {
          await new Promise(resolve => setTimeout(resolve, 10));
          if (c.comments.size !== last) { times.push(Math.round(performance.now() - started)); last = c.comments.size; }
        }
        const result = { amount, kind, expected, first, total: c.comments.size, inDom: c.layer.querySelectorAll('.danmaku').length, times, reserved: c.reserved };
        c.stop();
        return result;
      }, { amount, kind });
      assert.equal(sample.total, sample.expected, `${amount}/${kind}: total after 0.5 s equals the old single batch`);
      assert.equal(sample.inDom, sample.expected);
      assert.equal(sample.reserved, 0, 'nothing left reserved');
      assert.equal(sample.first, Math.ceil(sample.expected / 4), `${amount}/${kind}: first slice only at the event`);
      if (sample.expected >= 4) {
        assert.equal(sample.times.length, 3, `${amount}/${kind}: three later slices`);
        assert.ok(sample.times[0] >= 80 && sample.times[2] <= 400, `${amount}/${kind}: slices about 100 ms apart within ~0.3 s: ${sample.times}`);
      }
      results.totals.push(sample);
    }

    // With the stream running, the comments-per-second limit and the on-screen maximum still hold.
    results.perSecond = await page.evaluate(async () => {
      const c = new KokodaChaos.ChaosController();
      c.start({ barrageAmount: 96, barrageMode: 'burst' });
      const budget = KokodaShared.barrageBudget(96);
      const started = Date.now();
      c.event('found');
      let worstWindow = 0, worstSize = 0;
      while (Date.now() - started < 1600) {
        await new Promise(resolve => setTimeout(resolve, 20));
        const now = Date.now();
        worstWindow = Math.max(worstWindow, c.emissions.filter(time => now - time < 1000).length);
        worstSize = Math.max(worstSize, c.comments.size);
      }
      c.stop();
      return { worstWindow, worstSize, perSecond: budget.peakPerSecond, maximum: budget.peakMaximum, burst: budget.burst };
    });
    assert.ok(results.perSecond.worstWindow <= results.perSecond.perSecond, `per-second limit: ${JSON.stringify(results.perSecond)}`);
    assert.ok(results.perSecond.worstSize <= results.perSecond.maximum);
    assert.ok(results.perSecond.worstWindow >= results.perSecond.burst, 'stream still reaches the burst size');

    // Ending during the slices: nothing new appears afterwards.
    results.cancel = [];
    for (const end of ['stop', 'quiet', 'selecting', 'hidden']) {
      const sample = await page.evaluate(async end => {
        const c = new KokodaChaos.ChaosController();
        c.start({ barrageAmount: 96, barrageMode: 'burst' });
        c.event('found');
        const first = c.comments.size;
        if (end === 'stop') c.stop();
        if (end === 'quiet') c.setQuiet(true);
        if (end === 'selecting') c.setSelecting(true);
        if (end === 'hidden') {
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
          document.dispatchEvent(new Event('visibilitychange'));
        }
        const afterEnd = c.comments.size;
        await new Promise(resolve => setTimeout(resolve, 450));
        const later = { comments: c.comments.size, dom: c.layer ? c.layer.querySelectorAll('.danmaku').length : 0, reserved: c.reserved, timers: c.timers.size };
        if (end === 'hidden') delete document.hidden;
        c.stop();
        return { end, first, afterEnd, ...later };
      }, end);
      assert.ok(sample.first > 0);
      assert.deepEqual([sample.afterEnd, sample.comments, sample.dom, sample.reserved, sample.timers], [0, 0, 0, 0, 0], `${end}: no comments after the end`);
      results.cancel.push(sample);
    }

    // Reduced motion switched on during the slices.
    await page.evaluate(() => {
      globalThis.motionCase = new KokodaChaos.ChaosController();
      motionCase.start({ barrageAmount: 96, barrageMode: 'burst' });
      motionCase.event('found');
      globalThis.motionFirst = motionCase.comments.size;
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(450);
    results.reducedMotion = await page.evaluate(() => ({ first: motionFirst, comments: motionCase.comments.size, dom: motionCase.layer.querySelectorAll('.danmaku').length, reserved: motionCase.reserved }));
    await page.evaluate(() => motionCase.stop());
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.ok(results.reducedMotion.first > 0);
    assert.deepEqual([results.reducedMotion.comments, results.reducedMotion.dom, results.reducedMotion.reserved], [0, 0, 0]);

    // Through the content script: end the highlight right after the found event.
    await page.goto(pathToFileURL(preview).href);
    await page.locator('kokoda-finder-overlay .beacon').first().waitFor({ state: 'attached' });
    await page.evaluate(() => previewApply('highlight'));
    await page.locator('kokoda-finder-chaos .headline-found').waitFor({ state: 'attached' });
    const atEnd = await page.locator('kokoda-finder-chaos .danmaku').count();
    await page.evaluate(() => previewApply('normal'));
    await page.waitForTimeout(450);
    results.endHighlight = { atEnd, chaosHosts: await page.locator('kokoda-finder-chaos').count(), comments: await page.locator('kokoda-finder-chaos .danmaku').count() };
    assert.deepEqual([results.endHighlight.chaosHosts, results.endHighlight.comments], [0, 0]);

    // Quiet button right after the found event.
    await page.evaluate(() => previewApply('highlight'));
    await page.locator('kokoda-finder-chaos .headline-found').waitFor({ state: 'attached' });
    await page.locator('kokoda-finder-ui [data-action="quiet"]').click();
    await page.waitForTimeout(450);
    results.quietButton = { comments: await page.locator('kokoda-finder-chaos .danmaku').count() };
    assert.equal(results.quietButton.comments, 0);
    await page.evaluate(() => previewApply('normal'));

    assert.deepEqual(errors, []);
    const report = { transport: 'mocked', results, errors };
    fs.mkdirSync(path.join(root, 'screenshots'), { recursive: true });
    fs.writeFileSync(path.join(root, 'screenshots', 'burst-slicing.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ status: 'passed', totals: results.totals.map(t => `${t.amount}/${t.kind}: ${t.first} then ${t.total} (old batch ${t.expected}) at ${t.times.join('/')} ms`), perSecond: results.perSecond, cancel: results.cancel.map(c => c.end), reducedMotion: results.reducedMotion, endHighlight: results.endHighlight, quietButton: results.quietButton }, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
