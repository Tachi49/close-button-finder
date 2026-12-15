// Production DOM/CSS in isolated Chrome; extension transport is mocked by preview-bootstrap.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({ ...browserOptions(), headless: true });
  const errors = [], results = [];
  try {
    for (const screen of [{ width: 3840, height: 2160, dpr: 1 }, { width: 1920, height: 1080, dpr: 2 }]) {
      const page = await browser.newPage({ viewport: { width: screen.width, height: screen.height }, deviceScaleFactor: screen.dpr });
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(pathToFileURL(path.join(__dirname, 'preview.html')).href);
      await page.locator('kokoda-finder-overlay .beacon').first().waitFor({ state: 'attached' });
      await page.evaluate(() => previewApply('highlight', { barrageDensity: 'festival', barrageMode: 'continuous' }));
      await page.waitForFunction(() => document.querySelector('kokoda-finder-chaos')?.shadowRoot.querySelectorAll('.danmaku').length > 60);
      await page.waitForTimeout(350);
      const metrics = await page.locator('kokoda-finder-chaos .danmaku').evaluateAll(nodes => ({
        count: nodes.length, minFont: Math.min(...nodes.map(node => parseFloat(getComputedStyle(node).fontSize))),
        waves: new Set(nodes.map(node => node.parentElement)).size,
        moving: nodes.every(node => node.parentElement.getAnimations().some(a => a.animationName === 'danmaku-cross')),
        frontMin: Math.min(...nodes.filter(node => node.dataset.role !== 'sub').map(node => parseFloat(node.style.fontSize))),
        legible: nodes.every(node => {
          const style = getComputedStyle(node);
          const role = node.dataset.role;
          if (parseInt(style.fontWeight) < 700 || style.backdropFilter !== 'none' || style.pointerEvents !== 'none') return false;
          if (['clean', 'hero', 'cheer'].includes(role)) {
            if (style.webkitTextStrokeWidth !== '0px' || style.textShadow !== 'none' || style.borderRadius !== '999px') return false;
            if (role === 'clean') return style.color === 'rgb(8, 85, 196)' &&
              getComputedStyle(node, '::before').backgroundColor === 'rgb(11, 99, 246)';
            return style.backgroundImage.includes('linear-gradient') && style.color === 'rgb(255, 255, 255)';
          }
          const widths = { plain: 3.6, sub: 2.8, tint: 3.4 };
          return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.backgroundImage === 'none' &&
            style.paintOrder.startsWith('stroke') && parseFloat(style.webkitTextStrokeWidth) === widths[role] &&
            (role === 'sub' ? style.opacity === '0.74' && style.textShadow === 'none' : style.opacity === '1');
        }),
        colors: new Set(nodes.map(node => getComputedStyle(node).color)).size,
        positions: new Set(nodes.map(node => node.style.top)).size,
        words: new Set(nodes.map(node => node.textContent)).size
      }));
      assert.ok(metrics.count > 60 && metrics.count <= 180);
      assert.ok(metrics.frontMin >= (screen.dpr === 1 ? 48 : 28), 'high DPI must not shrink foreground text');
      assert.ok(metrics.minFont >= (screen.dpr === 1 ? 44 : 26), 'far layer stays readable');
      assert.ok(metrics.legible, 'outlined lettering or highlighted badge');
      assert.ok(metrics.moving && metrics.waves < metrics.count / 2, 'comments share horizontal animation');
      assert.ok(metrics.colors >= 4 && metrics.positions > 10 && metrics.words > 10);
      const captions = await page.locator('kokoda-finder-overlay .caption').evaluateAll(nodes => nodes.map(node => ({ text: node.textContent, x: node.style.getPropertyValue('--caption-x') })));
      assert.ok(new Set(captions.map(item => item.text)).size > 4);
      assert.ok(new Set(captions.map(item => item.x)).size > 4);
      await page.screenshot({ path: path.join(root, 'screenshots', `chaos-4k-${screen.dpr}x.png`) });
      results.push({ screen, ...metrics });
      await page.close();
    }

    const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(pathToFileURL(path.join(__dirname, 'preview.html')).href);
    await page.locator('kokoda-finder-overlay .beacon').first().waitFor({ state: 'attached' });
    await page.evaluate(() => previewApply('highlight'));
    await page.locator('kokoda-finder-ui [data-action="create"]').click();
    await page.locator('#multiply').scrollIntoViewIfNeeded();
    const target = await page.locator('#multiply').boundingBox();
    await page.mouse.click(target.x + 8, target.y + 8);
    await page.locator('kokoda-finder-ui .primary').click();
    await page.mouse.move(8, 8);
    const beacon = page.locator('kokoda-finder-overlay .beacon[data-generated]');
    await beacon.waitFor({ state: 'attached' });
    assert.equal(await beacon.locator('.arm').count(), 8);
    assert.equal(await beacon.getAttribute('data-aiming'), null);
    const button = page.locator('kokoda-finder-ui .generated-close');
    assert.ok(await button.evaluate(el => el.getRootNode().activeElement === el), 'keyboard focus retained');
    const box = await button.boundingBox();
    await page.mouse.move(box.x + 15, box.y + 15);
    await page.waitForTimeout(150);
    assert.equal(await beacon.getAttribute('data-aiming'), null, 'intro must show arrows even when initially near');
    await page.waitForTimeout(1300);
    await page.waitForFunction(() => document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelector('.beacon[data-generated][data-aiming]'));
    await page.locator('kokoda-finder-chaos .courtesy').waitFor();
    await page.mouse.move(8, 8);
    await page.waitForTimeout(200);
    assert.equal(await beacon.getAttribute('data-aiming'), null, 'automatic focus must not pin courtesy');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await page.waitForFunction(() => document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelector('.beacon[data-generated][data-aiming]'));
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#multiply').isVisible(), false);
    assert.equal(await beacon.count(), 0, 'generated decoration cleaned up with button');
    await page.locator('kokoda-finder-ui [data-action="undo"]').click();
    assert.equal(await page.locator('#multiply').isVisible(), true);

    // Exercise actual controller methods with deterministic clock steps, including a success after the last target disappears.
    // The initial comments arrive in 100 ms slices (about 0.3 s); count after they finish, with the
    // 100 ms stream paused meanwhile so the count is the event's initial amount only.
    const phases = await page.evaluate(async () => {
      previewApply('normal');
      const c = new KokodaChaos.ChaosController();
      c.start({ barrageDensity: 'festival', barrageMode: 'continuous' });
      c.event('success');
      c.stopStream();
      await new Promise(resolve => setTimeout(resolve, 450));
      const initial = c.comments.size;
      c.refreshStream();
      const peakCap = c.budget().maximum;
      c.emissions = []; c.tick();
      const continuedWithoutTargets = c.comments.size >= initial && !!c.interval;
      c.peakUntil = Date.now() - 1;
      const calmCap = c.budget().maximum;
      c.clearComments(); c.burstUntil = Date.now() - 1; c.tick();
      const stopped = !c.interval;
      c.stop();
      return { initial, peakCap, calmCap, continuedWithoutTargets, stopped, hostRemoved: !c.host, timers: c.timers.size };
    });
    assert.equal(phases.initial, 48);
    assert.equal(phases.peakCap, 180);
    assert.equal(phases.calmCap, 60);
    assert.ok(phases.continuedWithoutTargets && phases.stopped && phases.hostRemoved && phases.timers === 0);
    const custom = await page.evaluate(async () => {
      const c = new KokodaChaos.ChaosController();
      c.start({ barrageAmount: 180, barrageMode: 'continuous' });
      c.event('success');
      c.stopStream();
      await new Promise(resolve => setTimeout(resolve, 450));
      const festival = c.comments.size;
      c.refreshStream();
      c.setSettings({ barrageAmount: 17 });
      const trimmed = c.comments.size;
      const paper = c.layer.querySelectorAll('.confetti').length;
      c.event('success');
      const peak = c.budget().maximum;
      const bounded = c.comments.size <= 17;
      c.setSettings({ barrageAmount: 0 });
      c.event('success');
      const zero = c.comments.size === 0 && !c.interval && !c.layer.querySelectorAll('.confetti').length;
      c.setSettings({ barrageAmount: 1 });
      c.emissions = []; c.event('found');
      const one = c.comments.size;
      c.stop();
      return { festival, trimmed, paper, peak, bounded, zero, one, timers: c.timers.size };
    });
    assert.ok(custom.festival > 17);
    assert.ok(custom.trimmed <= 6 && custom.paper <= 12 && custom.bounded && custom.zero);
    assert.equal(custom.peak, 17); assert.equal(custom.one, 1); assert.equal(custom.timers, 0);
    // Use the real event dictionaries. Vary batch size without sleeping or
    // measuring compositor timing. Every depth still uses one transform per batch.
    const design = await page.evaluate(() => {
      const breakdown = [];
      for (const kind of ['found', 'created', 'success', 'undo', 'tiny', 'edge', 'many']) {
        const c = new KokodaChaos.ChaosController();
        c.start({ barrageAmount: 180 });
        c.event(['tiny', 'edge', 'many'].includes(kind) ? 'found' : kind, { [kind]: true });
        c.stopStream();
        c.cancelSlices();
        let n = 0;
        while (c.comments.size < 180) {
          c.emissions = [];
          c.emitBatch(c.peakWords, [11, 3, 12, 7, 5, 2][n++ % 6]);
          if (n > 60) throw new Error('Wave stalled');
        }
        const counts = { plain: 0, sub: 0, tint: 0, clean: 0, hero: 0, cheer: 0 };
        let valid = true;
        for (const el of c.comments) {
          const role = el.dataset.role;
          counts[role]++;
          const wave = el.parentElement;
          const rear = role === 'sub';
          const seconds = wave.getAnimations()[0].effect.getTiming().duration / 1000;
          const speed = parseFloat(wave.style.width) / seconds;
          valid &&= wave.classList.contains('wave-back') === rear &&
            (speed < 30) === rear &&
            (parseInt(getComputedStyle(wave).zIndex) === 1) === rear &&
            (parseFloat(el.style.fontSize) < Math.round(c.baseSize())) === rear;
          if (role === 'cheer') valid &&= kind === 'success' && ['大勝利🎉', 'ナイスクリック👏'].includes(el.textContent);
          if (['ちっさｗｗｗ', '888888888888', 'いやもう分かったわ', '米粒サイズ', 'お見事'].includes(el.textContent)) valid &&= rear;
          if (['いたぞおおおお！！', '圧倒的ご案内'].includes(el.textContent)) valid &&= role === 'hero';
          if (['本日の主役：×', 'ないなら作る。', '×祭り開催中！'].includes(el.textContent)) valid &&= role === 'clean';
        }
        c.stop();
        breakdown.push({ kind, counts, valid, timers: c.timers.size });
      }
      return breakdown;
    });
    for (const { kind, counts, valid, timers } of design) {
      assert.ok(valid && !timers, JSON.stringify({ kind, counts, valid, timers }));
      assert.ok(counts.plain >= 82 && counts.plain <= 98 && counts.sub >= 38 && counts.sub <= 52, JSON.stringify(counts));
      assert.ok(counts.tint >= 8 && counts.tint <= 11 && counts.clean > 0 && counts.hero > 0);
      const badges = counts.clean + counts.hero + counts.cheer;
      assert.ok(badges >= 33 && badges <= 40);
      assert.equal(counts.cheer > 0, kind === 'success');
    }
    results.push({ design });
    // Simulate an already occupied right edge without reading a live animation.
    const busy = await page.evaluate(() => {
      const c = new KokodaChaos.ChaosController();
      c.start({ barrageAmount: 180 });
      for (const y of c.availableRows()) {
        c.rowEnds.set(y, { time: performance.now(), end: 144, speed: 0, word: '本日の主役：×' });
      }
      c.emitBatch(c.peakWords, 1);
      const [item] = c.comments;
      const x = parseFloat(item.style.left) + 105;
      const word = item.textContent;
      const wave = item.parentElement;
      const travel = wave.getAnimations()[0].effect.getTiming().duration;
      const exit = parseFloat(wave.style.width);
      c.stop();
      return { x, word, travel, exit, timers: c.timers.size };
    });
    assert.equal(busy.x, 144);
    assert.notEqual(busy.word, '本日の主役：×');
    assert.ok(busy.exit > busy.x + 20 && busy.travel > 4800 && busy.travel <= 7001 && !busy.timers);
    // Count operations, not wall time. Simulate several peak windows without
    // waiting for CSS motion, then exercise stationary and moving targets.
    const waves = await page.evaluate(async () => {
      const c = new KokodaChaos.ChaosController();
      c.start({ barrageAmount: 180 });
      const [sheet] = c.shadow.adoptedStyleSheets;
      if (!sheet?.cssRules.length || sheet.href !== null) throw new Error('Expected an inline constructed stylesheet');
      c.peakUntil = Date.now() + 4500;
      const observer = new MutationObserver(() => {});
      observer.observe(c.layer, { childList: true });
      const words = c.peakWords;
      for (let i = 0; i < 15; i++) {
        if (i === 7 || i === 14) c.emissions = [];
        c.emitBatch(words, 12);
      }
      const appends = observer.takeRecords().length;
      observer.disconnect();
      const count = c.comments.size;
      const timerCount = c.timers.size;
      c.confetti();
      const paperTimers = c.timers.size - timerCount;
      const first = c.layer.querySelector('.wave');
      first.dispatchEvent(new AnimationEvent('animationend', { bubbles: true, animationName: 'danmaku-cross' }));
      const afterEnd = c.comments.size;
      const timerFreed = c.timers.size === timerCount;
      let reads = 0;
      for (const node of c.comments) {
        const original = node.getBoundingClientRect.bind(node);
        node.getBoundingClientRect = () => { reads++; return original(); };
      }
      const rect = new DOMRect(510, 364, 24, 24);
      c.protectTargets([{ rect }, { rect: new DOMRect(515, 370, 24, 24) }]);
      const clip = getComputedStyle(c.accents).clipPath;
      const uncut = getComputedStyle(c.layer).clipPath === 'none' &&
        [...c.comments].every(node => {
          const box = Element.prototype.getBoundingClientRect.call(node);
          return !c.accents.contains(node) && (box.bottom < rect.top - 12 || box.top > 394 + 12);
        });
      const ctx = document.createElement('canvas').getContext('2d');
      const path = new Path2D(c.protectedArea);
      const gap = !ctx.isPointInPath(path, 520, 378, 'evenodd') && ctx.isPointInPath(path, 90, 90, 'evenodd');
      c.protectTargets([]);
      const cleared = !c.accents.style.clipPath;
      // Aim elsewhere to check evacuation separately from the resting gap.
      rect.y += 200;
      for (let i = 0; i < 120; i++) c.setAiming(rect);
      const safe = () => [...c.comments].every(node => {
        const box = Element.prototype.getBoundingClientRect.call(node);
        return box.bottom <= rect.top - 36 || box.top >= rect.bottom + 36;
      });
      const evacuated = safe() && c.comments.size > 0 && c.comments.size < afterEnd;
      c.emissions = [];
      c.emitBatch(words, 12);
      const stillClear = safe();
      c.clearAiming();
      c.clearComments();
      const removed = !c.layer.querySelector('.wave,.danmaku') && !c.waveTimers.size;
      c.emissions = [];
      c.event('found');
      const pending = c.reserved > 0;
      c.setSettings({ commentsEnabled: false });
      c.setSettings({ commentsEnabled: true });
      const canceled = !c.sliceTimers.size && !c.reserved && !c.comments.size;
      c.stop();
      return { count, appends, timerCount, paperTimers, afterEnd, timerFreed, clip, gap, uncut, cleared, reads,
        evacuated, stillClear, removed, pending, canceled, timers: c.timers.size };
    });
    assert.equal(waves.count, 180);
    assert.equal(waves.appends, 15);
    assert.ok(waves.timerCount <= 16 && waves.paperTimers === 1 && waves.timerFreed);
    assert.equal(waves.afterEnd, 168);
    assert.match(waves.clip, /^path\(evenodd/);
    assert.ok(waves.gap && waves.uncut && waves.cleared, 'target moves across live rows without cutting through comments');
    assert.equal(waves.reads, 0, 'no comment geometry reads on pointer movement');
    for (const key of ['evacuated', 'stillClear', 'removed', 'pending', 'canceled']) assert.equal(waves[key], true, key);
    assert.equal(waves.timers, 0);
    // DOM count alone concealed a completely blank screen near second six.
    // Measure the actual transformed boxes across peak, handoff and steady flow.
    const continuity = await page.evaluate(async () => {
      const c = new KokodaChaos.ChaosController();
      c.start({ barrageAmount: 96, barrageMode: 'continuous' });
      const rect = new DOMRect(670, 375, 30, 30);
      c.protectTargets([{ rect }]);
      c.updateTargets([{ element: document.body }]);
      const start = performance.now();
      let minVisible = Infinity, peak = 0, clipped = 0, samples = 0, worstSecond = 0;
      while (performance.now() - start < 11200) {
        await new Promise(resolve => setTimeout(resolve, 100));
        const elapsed = performance.now() - start;
        peak = Math.max(peak, c.comments.size);
        worstSecond = Math.max(worstSecond, c.emissions.filter(time => Date.now() - time < 1000).length);
        if (elapsed < 2800) continue;
        let visible = 0;
        for (const node of c.comments) {
          const box = node.getBoundingClientRect();
          if (box.right <= 0 || box.left >= innerWidth || box.bottom <= 0 || box.top >= innerHeight) continue;
          visible++;
          if (box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top) clipped++;
        }
        samples++;
        minVisible = Math.min(minVisible, visible);
      }
      c.stop();
      return { minVisible, peak, clipped, samples, worstSecond, timers: c.timers.size };
    });
    assert.ok(continuity.samples > 55 && continuity.minVisible >= 10, JSON.stringify(continuity));
    assert.equal(continuity.peak, 96);
    assert.ok(continuity.worstSecond <= 48);
    assert.equal(continuity.clipped, 0);
    assert.equal(continuity.timers, 0);
    assert.deepEqual(errors, []);
    const report = { transport: 'mocked', results, generatedArrowToCourtesy: true, keyboardHideUndo: true, phases, waves, continuity, errors };
    fs.writeFileSync(path.join(root, 'screenshots', 'chaos-polish.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });


