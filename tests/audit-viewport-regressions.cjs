'use strict';
// Isolated real DOM/input. Extension transport is mocked, not a real MV3 test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(process.env.KOKODA_TEST_ROOT || path.join(__dirname, '..'));
const output = path.resolve(process.env.KOKODA_TEST_OUTPUT || path.join(root, 'screenshots', 'audit-viewport'));
const report = { transport: 'mock extension API; real DOM, layout and trusted input', root, cases: [], errors: [] };
fs.mkdirSync(output, { recursive: true });

(async () => {
  const browser = await chromium.launch({ ...browserOptions(), headless: true, args: ['--disable-background-networking', '--no-first-run'] });
  report.browser = browser.version();
  let page;
  try {
    async function setup(viewport = { width: 320, height: 200 }, dense = false) {
      if (page) await page.close();
      page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
      page.setDefaultTimeout(1800);
      page.on('pageerror', error => report.errors.push(error.message));
      await page.goto(pathToFileURL(path.join(root, 'tests/preview.html')).href);
      await page.waitForFunction(() => typeof previewApply === 'function');
      await page.evaluate(async dense => {
        await previewApply('highlight', { manualLevel: 1 });
        document.body.replaceChildren();
        document.body.style.minHeight = '1600px';
        const target = document.createElement('section'); target.id = 'target';
        target.setAttribute('aria-label', '選択範囲に説明がある一般的なカード');
        target.style.cssText = 'position:fixed;left:80px;top:65px;width:160px;height:60px;background:pink';
        target.textContent = 'Fixture range'; document.body.append(target);
        window.pageActivations = 0; document.body.addEventListener('click', () => window.pageActivations++);
        if (dense) {
          const hidden = document.createElement('div'); hidden.hidden = true;
          for (let i = 0; i < 257; i++) { const b = document.createElement('button'); b.setAttribute('aria-label', 'Close'); hidden.append(b); }
          document.body.append(hidden);
        }
      }, dense);
      if (dense) await page.waitForTimeout(200);
    }
    const ui = selector => page.locator('kokoda-finder-ui ' + selector);
    async function select() {
      await ui('[data-action=create]').click();
      await ui('[data-picker-direction="1"]').click();
      assert.match(await ui('.picker-description').innerText(), /^選択中: section/);
    }
    async function rects(selector) {
      return ui(selector).evaluate(el => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, overflowY: getComputedStyle(el).overflowY };
      });
    }
    async function withinViewport(selector) {
      const r = await rects(selector), viewport = page.viewportSize();
      assert.ok(r.x >= 0 && r.y >= 0 && r.right <= viewport.width + 1 && r.bottom <= viewport.height + 1, JSON.stringify(r));
      return r;
    }
    async function scrollPanelToBottom(selector) {
      const r = await withinViewport(selector);
      await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
      await page.mouse.wheel(0, 1000);
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => scrollY), 0, 'panel wheel input must not scroll the underlying page');
    }
    async function test(name, fn) {
      const entry = { name }; report.cases.push(entry);
      try { await fn(entry); entry.status = 'passed'; }
      catch (error) { entry.status = 'failed'; entry.error = String(error.stack || error); process.exitCode = 1; }
      if (page) await page.screenshot({ path: path.join(output, name + '.png') });
      console.log(entry.status.toUpperCase() + ' ' + name + (entry.error ? ': ' + entry.error.split('\n')[0] : ''));
    }
    await test('short-pointer-create-cancel-undo', async entry => {
      await setup(); await select(); entry.panel = await withinViewport('.picker-panel');
      await page.screenshot({ path: path.join(output, 'short-picker-selected.png') });
      await ui('.picker-panel .primary').click();
      await ui('.generated-close').click(); assert.equal(await page.locator('#target').isVisible(), false);
      await ui('[data-action=undo]').click(); assert.equal(await page.locator('#target').isVisible(), true);
      await select(); await ui('.picker-panel button').filter({ hasText: 'キャンセル' }).click();
      assert.equal(await ui('.picker-panel').count(), 0);
      assert.equal(await page.evaluate(() => pageActivations), 0);
    });
    await test('short-keyboard-focus-revealed', async entry => {
      await setup(); await select(); entry.panel = await withinViewport('.picker-panel'); entry.focus = [];
      for (let i = 0; i < 7; i++) {
        await page.keyboard.press('Tab');
        const value = await ui('.picker-panel').evaluate(panel => {
          const focused = panel.getRootNode().activeElement, r = focused.getBoundingClientRect(), p = panel.getBoundingClientRect();
          return { text: focused.textContent, top: r.top, bottom: r.bottom, panelTop: p.top, panelBottom: p.bottom, scrollY };
        });
        entry.focus.push(value);
        assert.ok(value.top >= value.panelTop && value.bottom <= value.panelBottom, JSON.stringify(value));
        assert.equal(value.scrollY, 0, 'picker focus must not scroll the underlying page');
      }
      for (let i = 0; i < 8; i++) {
        if (await ui('.picker-panel .primary').evaluate(el => el.getRootNode().activeElement === el)) break;
        await page.keyboard.press('Tab');
      }
      assert.equal(await ui('.picker-panel .primary').evaluate(el => el.getRootNode().activeElement === el), true);
      await page.keyboard.press('Enter'); assert.equal(await ui('.generated-close').count(), 1);
      await page.keyboard.press('Enter'); assert.equal(await page.locator('#target').isVisible(), false);
      assert.equal(await ui('[data-action=undo]').evaluate(el => el.getRootNode().activeElement === el), true);
      await page.keyboard.press('Enter'); assert.equal(await page.locator('#target').isVisible(), true);
      await page.keyboard.press('Enter'); assert.equal(await ui('.picker-panel').count(), 1);
      await page.keyboard.press('Escape'); assert.equal(await ui('.picker-panel').count(), 0);
      assert.equal(await ui('[data-action=create]').evaluate(el => el.getRootNode().activeElement === el), true);
      assert.equal(await page.evaluate(() => pageActivations), 0);
    });
    await test('short-visible-notice-and-five-fallbacks', async entry => {
      await setup({ width: 1100, height: 800 }, true);
      for (let i = 0; i < 5; i++) { await select(); await ui('.picker-panel .primary').click(); }
      assert.equal(await ui('.action-bar .generated-close-fallback').count(), 5);
      await page.setViewportSize({ width: 320, height: 200 });
      await select(); await ui('.picker-panel button').filter({ hasText: '範囲を広げる' }).click();
      const notice = ui('.picker-panel .ui-status-visible');
      await scrollPanelToBottom('.picker-panel'); assert.match(await notice.innerText(), /広げられません/);
      await withinViewport('.picker-panel .ui-status-visible');
      assert.equal(await notice.getAttribute('aria-live'), 'polite');
      await ui('.picker-panel .primary').click();
      assert.equal(await ui('.generated-close-fallback').count(), 5);
      const status = ui('.action-bar .ui-status-visible');
      await scrollPanelToBottom('.action-bar'); assert.match(await status.innerText(), /5個まで/);
      entry.toolbar = await withinViewport('.action-bar'); entry.notice = await withinViewport('.action-bar .ui-status-visible');
      await page.screenshot({ path: path.join(output, 'short-five-fallbacks-notice.png') });
      assert.ok(entry.toolbar.scrollHeight > entry.toolbar.clientHeight, 'five fallback controls should have a scrollable toolbar');
      for (let i = 0; i < 5; i++) {
        await ui('.generated-close-fallback').last().click(); assert.equal(await page.locator('#target').isVisible(), false);
        await ui('[data-action=undo]').click(); assert.equal(await page.locator('#target').isVisible(), true);
      }
      assert.equal(await ui('.generated-close').count(), 0); assert.equal(await page.evaluate(() => pageActivations), 0);
    });
    await test('normal-layout-and-visible-notice', async entry => {
      await setup({ width: 1100, height: 800 }); await select();
      entry.panel = await withinViewport('.picker-panel');
      assert.equal(entry.panel.scrollHeight, entry.panel.clientHeight);
      assert.ok(entry.panel.width <= 550, 'normal-width picker should retain its established sizing');
      await page.screenshot({ path: path.join(output, 'normal-picker-selected.png') });
      await ui('.picker-panel button').filter({ hasText: '範囲を広げる' }).click();
      await withinViewport('.picker-panel .ui-status-visible');
      await page.keyboard.press('Escape');
      entry.toolbar = await withinViewport('.action-bar');
      assert.equal(entry.toolbar.scrollHeight, entry.toolbar.clientHeight);
      assert.equal(await page.evaluate(() => pageActivations), 0);
    });
    await test('selected-picker-actions-stay-together', async entry => {
      await setup({ width: 1280, height: 800 });
      await ui('[data-action=create]').click();
      await page.mouse.click(125, 100);
      const panel = ui('.picker-panel[data-picked]');
      await panel.waitFor();
      entry.widths = [];
      for (const width of [1280, 720, 579, 578, 496, 495, 375, 365, 320, 280]) {
        await page.setViewportSize({ width, height: 480 });
        const layout = await panel.evaluate(p => {
          const rect = p.getBoundingClientRect();
          const controls = [...p.querySelectorAll('button')];
          const boxes = controls.map(b => b.getBoundingClientRect());
          const desc = p.querySelector('.picker-description');
          return {
            count: boxes.length, rows: new Set(boxes.map(r => r.top)).size,
            inside: boxes.every(b => b.left >= rect.left && b.right <= rect.right && b.bottom <= rect.bottom),
            overflow: p.scrollWidth - p.clientWidth, cancel: controls.at(-1).textContent,
            readable: p.querySelector('.primary').getAttribute('aria-describedby') === desc.id && !!desc.textContent,
            hidden: getComputedStyle(desc).clipPath === 'inset(50%)'
          };
        });
        assert.deepEqual(layout, { count: 6, rows: 1, inside: true, overflow: 0, cancel: 'キャンセル',
          readable: true, hidden: true }, 'picker width ' + width);
        entry.widths.push(width);
      }
      await ui('.picker-cancel').click();
      assert.equal(await panel.count(), 0);
      assert.equal(await page.evaluate(() => pageActivations), 0);
    });
    assert.deepEqual(report.errors, []);
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
