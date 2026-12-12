// Real DOM tests in an isolated browser; extension transport is deliberately mocked.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');

(async () => {
  const browser = await chromium.launch({ ...browserOptions(), headless: true });
  let count = 0;
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    const beacons = page.locator('kokoda-finder-overlay .beacon');
    const quiet = page.locator('kokoda-finder-ui [data-action="quiet"]');
    async function reset(extra = {}) {
      await page.goto(pathToFileURL(path.join(__dirname, 'preview.html')).href);
      await beacons.first().waitFor({ state: 'attached' });
      await page.evaluate(extra => previewApply('highlight', { manualLevel: 3, quiet: false, commentsEnabled: true, ...extra }), extra);
    }
    async function selectAt(selector) {
      await page.locator(selector).scrollIntoViewIfNeeded();
      const box = await page.locator(selector).boundingBox();
      await page.mouse.click(box.x + 10, box.y + 10);
      await page.locator('kokoda-finder-ui .picker-panel .primary').waitFor();
    }
    async function test(name, fn) { await fn(); count++; console.log(`PASS ${name}`); }

    await test('live LEVEL changes keep quiet control accurate and usable', async () => {
      await reset();
      await page.evaluate(() => previewApply('highlight', { manualLevel: 2 }));
      assert.equal(await quiet.isVisible(), false);
      await page.evaluate(() => previewApply('highlight', { manualLevel: 3 }));
      await quiet.click();
      assert.equal(await quiet.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('kokoda-finder-chaos .danmaku').count(), 0);
      await page.evaluate(() => previewApply('highlight', { barrageDensity: 'low' }));
      assert.equal(await quiet.getAttribute('aria-pressed'), 'true');
      await quiet.click();
      assert.equal(await quiet.getAttribute('aria-pressed'), 'false');
    });

    await test('comment OFF clears existing comments immediately; lowering density enforces new cap', async () => {
      await reset({ barrageDensity: 'festival', barrageMode: 'continuous' });
      await page.waitForFunction(() => document.querySelector('kokoda-finder-chaos')?.shadowRoot.querySelectorAll('.danmaku').length > 8);
      await page.evaluate(() => previewApply('highlight', { barrageDensity: 'low' }));
      assert.ok(await page.locator('kokoda-finder-chaos .danmaku').count() <= 8);
      await page.evaluate(() => previewApply('highlight', { commentsEnabled: false }));
      assert.equal(await page.locator('kokoda-finder-chaos .danmaku').count(), 0);
    });

    await test('quiet mode survives destruction and recreation of decoration host', async () => {
      await reset();
      await quiet.click();
      await page.evaluate(() => { document.querySelector('kokoda-finder-overlay').remove(); });
      await page.locator('kokoda-finder-overlay[data-quiet]').waitFor({ state: 'attached' });
      assert.equal(await page.locator('kokoda-finder-overlay .ring').first().evaluate(el => getComputedStyle(el).animationName), 'none');
    });

    await test('quiet/reduced-motion cannot recreate courtesy text on pointer movement', async () => {
      await reset();
      await quiet.click();
      const box = await page.locator('button.named').boundingBox();
      await page.mouse.move(box.x + 5, box.y + 5);
      await page.waitForTimeout(180);
      assert.equal(await page.locator('kokoda-finder-chaos .courtesy').count(), 0);
      await quiet.click();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.mouse.move(box.x + 6, box.y + 6);
      await page.waitForTimeout(180);
      assert.equal(await page.locator('kokoda-finder-chaos :is(.courtesy,.headline,.danmaku,.confetti)').count(), 0);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    });

    await test('native modal leaves extension controls usable; native close remains clickable', async () => {
      await reset();
      await page.locator('#native').click();
      await page.waitForFunction(() => document.querySelector('#real-dialog kokoda-finder-ui'));
      await page.waitForTimeout(150);
      assert.equal(await beacons.count(), 1, 'inert background candidates should not compete with modal close');
      await quiet.click();
      assert.equal(await quiet.getAttribute('aria-pressed'), 'true');
      await page.locator('#real-dialog > button').click();
      await page.waitForFunction(() => document.querySelector('kokoda-finder-ui').parentElement === document.documentElement);
      await quiet.click();
    });

    await test('iframe selection intercepts content clicks and creates reversible close for whole frame', async () => {
      await reset();
      await page.evaluate(() => {
        window.frameClicks = 0;
        window.addEventListener('message', event => { if (event.data === 'frame-link-clicked') window.frameClicks++; });
        const frame = document.createElement('iframe');
        frame.id = 'review-frame';
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.style.cssText = 'position:fixed;left:30px;top:200px;width:400px;height:180px;z-index:9999';
        frame.srcdoc = '<button style="width:100%;height:150px">iframe link</button>';
        document.body.append(frame);
      });
      await page.frameLocator('#review-frame').locator('button').waitFor();
      await page.frameLocator('#review-frame').locator('button').evaluate(button => {
        button.addEventListener('click', () => { button.dataset.clicked = 'true'; button.ownerDocument.defaultView.parent.postMessage('frame-link-clicked', '*'); });
      });
      await page.locator('kokoda-finder-ui [data-action="create"]').click();
      await selectAt('#review-frame');
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => window.frameClicks), 0);
      assert.match(await page.locator('kokoda-finder-ui .picker-panel').innerText(), /iframe/);
      await page.locator('kokoda-finder-ui .primary').click();
      assert.equal(await page.locator('kokoda-finder-ui .generated-close').evaluate(button => button.getRootNode().activeElement === button), true);
      await page.locator('kokoda-finder-ui .generated-close').click();
      assert.equal(await page.locator('#review-frame').isVisible(), false);
      await page.locator('kokoda-finder-ui [data-action="undo"]').click();
      assert.equal(await page.locator('#review-frame').isVisible(), true);
      // Chromium suppresses pointer input briefly after an opaque-origin frame moves/reappears.
      await page.waitForTimeout(650);
      await page.frameLocator('#review-frame').locator('button').click();
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => window.frameClicks), 1, 'iframe click did not recover after Undo');
    });

    await test('candidate disappearance alone does not trigger success', async () => {
      await reset();
      await page.evaluate(() => {
        document.querySelectorAll('.card').forEach(el => el.remove());
        const modal = document.createElement('div');
        modal.className = 'modal';
        modal.style.cssText = 'position:fixed;left:30px;top:180px;padding:50px;background:white';
        const button = document.createElement('button');
        button.id = 'disappearing-close'; button.textContent = '×';
        button.addEventListener('click', () => button.remove());
        modal.append(button); document.body.append(modal);
      });
      await page.waitForTimeout(200);
      await page.locator('#disappearing-close').click();
      await page.waitForTimeout(1400);
      assert.equal(await page.locator('kokoda-finder-chaos .headline-success').count(), 0);
    });

    await test('wrong-document and older-revision state messages are ignored', async () => {
      await reset();
      await page.evaluate(() => previewMessage({ type: 'APPLY_STATE', config: { revision: 9999, topDocumentToken: 'old-document', globalEnabled: false, mode: 'off' } }));
      assert.equal(await page.locator('kokoda-finder-ui').count(), 1);
      await page.evaluate(() => previewMessage({ type: 'APPLY_STATE', config: { revision: -1, globalEnabled: false, mode: 'off' } }));
      assert.equal(await page.locator('kokoda-finder-ui').count(), 1);
    });

    await test('global OFF restores detached hidden element before site reinserts it', async () => {
      await reset();
      await page.locator('kokoda-finder-ui [data-action="create"]').click();
      await selectAt('#multiply');
      await page.locator('kokoda-finder-ui .primary').click();
      await page.locator('kokoda-finder-ui .generated-close').click();
      await page.evaluate(() => { window.detachedTarget = document.querySelector('#multiply'); window.detachedTarget.remove(); });
      await page.evaluate(() => previewApply('off'));
      assert.equal(await page.evaluate(() => window.detachedTarget.hasAttribute('data-kokoda-cbf-hidden')), false);
    });

    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ testsPassed: count, pageErrors: errors, transport: 'mocked' }, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
