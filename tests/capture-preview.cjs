// Optional developer utility; uses the bundled Playwright installation on this PC.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
(async () => {
  const html = fs.readFileSync(path.join(root, 'test.html'), 'utf8')
    .replace('href="test.css"', 'href="../test.css"')
    .replace('src="test.js"', 'src="../test.js"')
    .replace('</head>', '<link rel="stylesheet" href="../host.css"><script>globalThis.__KOKODA_TEST_SEED__=42</script><script src="preview-bootstrap.js" defer></script><script src="../shared.js" defer></script><script src="../detector.js" defer></script><script src="../shadow-styles.js" defer></script><script src="../chaos.js" defer></script><script src="../content.js" defer></script></head>');
  fs.writeFileSync(path.join(__dirname, 'preview.html'), html);
  fs.mkdirSync(path.join(root, 'screenshots'), { recursive: true });
  const browser = await chromium.launch({ ...browserOptions(), headless: true, args: ['--disable-background-networking', '--no-first-run'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1080 }, deviceScaleFactor: 1 });
    const errors = [];
    async function selectAt(selector, x = 8, y = 8) {
      await page.locator(selector).scrollIntoViewIfNeeded();
      const box = await page.locator(selector).boundingBox();
      await page.mouse.click(box.x + x, box.y + y);
    }
    page.on('pageerror', error => { errors.push(error.message); console.error('PAGEERROR', error.message); });
    await page.route('http://**/*', route => route.abort());
    await page.route('https://**/*', route => route.abort());
    await page.goto(pathToFileURL(path.join(__dirname, 'preview.html')).href);
    await page.locator('kokoda-finder-overlay .beacon').first().waitFor({ state: 'attached' });
    if (await page.locator('kokoda-finder-overlay .beacon[data-level="1"]').count() === 0) throw new Error('Normal mode is not LEVEL 1');
    await page.locator('.card.delayed').waitFor();
    const xBrand = page.locator('.x-brand');
    const xBox = await xBrand.boundingBox();
    const xBrandHighlighted = await page.locator('kokoda-finder-overlay .beacon').evaluateAll((effects, box) => effects.some(effect => {
      const left = Number.parseFloat(effect.style.left), top = Number.parseFloat(effect.style.top);
      return left >= box.x && left <= box.x + box.width && top >= box.y && top <= box.y + box.height;
    }), xBox);
    if (xBrandHighlighted) throw new Error('X brand icon was falsely highlighted');
    await page.evaluate(() => previewApply('highlight'));
    await page.locator('kokoda-finder-ui .action-bar').waitFor({ state: 'attached' });
    if (await page.locator('kokoda-finder-overlay .beacon[data-level="3"]').count() === 0) throw new Error('Highlight mode is not LEVEL 3');
    await page.locator('kokoda-finder-chaos .headline').first().waitFor({ state: 'attached' });
    await page.locator('kokoda-finder-chaos .danmaku').first().waitFor({ state: 'attached' });
    if (await page.locator('kokoda-finder-chaos').count() !== 1) throw new Error('Chaos layer is not top-frame singleton');
    if (await page.locator('kokoda-finder-chaos .danmaku').count() > 96) throw new Error('Medium barrage exceeded its DOM budget');
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(root, 'screenshots', 'level-3-full.png') });
    const aimTarget = page.locator('button.named');
    const aimBox = await aimTarget.boundingBox();
    await page.mouse.move(aimBox.x + aimBox.width / 2, aimBox.y + aimBox.height / 2);
    await page.locator('kokoda-finder-overlay .beacon[data-aiming]').first().waitFor({ state: 'attached' });
    await page.locator('kokoda-finder-chaos .courtesy').waitFor({ state: 'attached' });
    await page.mouse.move(10, 10);
    await page.locator('kokoda-finder-chaos .courtesy').waitFor({ state: 'detached' });
    const quietButton = page.locator('kokoda-finder-ui [data-action="quiet"]');
    const quietState = await quietButton.evaluate(button => ({ hidden: button.hidden, disabled: button.disabled, display: getComputedStyle(button).display }));
    if (quietState.hidden || quietState.disabled || quietState.display === 'none') throw new Error(`Quiet control unavailable: ${JSON.stringify(quietState)}`);
    await quietButton.click();
    if (await page.locator('kokoda-finder-chaos .danmaku').count()) throw new Error('Quiet mode left moving comments');
    await quietButton.click();
    await page.screenshot({ path: path.join(root, 'screenshots', 'level-3-tiny.png'), clip: { x: 1050, y: 330, width: 390, height: 400 } });
    const before = await page.locator('.card').count();
    await page.locator('button.tiny').click();
    if (await page.locator('.card').count() !== before - 1) throw new Error('Tiny button click failed');
    await page.locator('kokoda-finder-chaos .headline-success').waitFor({ state: 'attached', timeout: 3000 });

    const resultBeforeSelection = await page.locator('#result').textContent();
    await page.locator('kokoda-finder-ui [data-action="create"]').click();
    if (await page.locator('kokoda-finder-chaos[data-selecting]').count() !== 1 || await page.locator('kokoda-finder-chaos .danmaku').count()) throw new Error('Selection mode did not quiet chaos effects');
    await selectAt('#multiply');
    if (await page.locator('#result').textContent() !== resultBeforeSelection) throw new Error('Selection click activated the page button');
    await page.locator('kokoda-finder-ui .picker-panel .primary').click();
    const generatedBox = await page.locator('kokoda-finder-ui .generated-close').boundingBox();
    assert.ok(generatedBox.x >= 0 && generatedBox.y >= 0 && generatedBox.x + generatedBox.width <= 1440 && generatedBox.y + generatedBox.height <= 1080, 'Generated close escaped viewport');
    await page.locator('kokoda-finder-ui .generated-close').click();
    if (await page.locator('#multiply').getAttribute('data-kokoda-cbf-hidden') === null) throw new Error('Generated close did not hide target');
    await page.locator('kokoda-finder-chaos .headline-success').first().waitFor({ state: 'attached' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(100);
    if (await page.locator('kokoda-finder-chaos :is(.danmaku,.headline,.confetti,.courtesy)').count()) throw new Error('Reduced motion left moving chaos elements');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('#multiply').evaluate(element => { element.style.color = 'rgb(1, 2, 3)'; });

    await page.evaluate(() => previewApply('normal'));
    if (await page.locator('kokoda-finder-chaos').count()) throw new Error('Highlight OFF left chaos layer behind');
    if (await page.locator('#multiply').getAttribute('data-kokoda-cbf-hidden') === null) throw new Error('Highlight OFF removed manual hide');
    await page.evaluate(() => previewMessage({ type: 'UNDO_MANUAL_HIDE' }));
    if (await page.locator('#multiply').getAttribute('data-kokoda-cbf-hidden') !== null) throw new Error('Undo did not restore target');
    if ((await page.locator('#multiply').getAttribute('style') || '').includes('rgb(1, 2, 3)') === false) throw new Error('Undo overwrote a site style change');

    await page.evaluate(() => previewApply('highlight'));
    await page.locator('kokoda-finder-ui [data-action="create"]').click();
    await selectAt('#disclose');
    await page.keyboard.press('Escape');
    await page.locator('kokoda-finder-ui .picker-panel').waitFor({ state: 'detached' });
    const beforeNormalClick = await page.locator('#result').textContent();
    await page.locator('#disclose').click();
    if (await page.locator('#result').textContent() === beforeNormalClick) throw new Error('Page interaction did not recover after Escape');
    await page.evaluate(() => {
      const temporary = document.createElement('button');
      temporary.id = 'temporary-selection-target';
      temporary.textContent = 'temporary';
      temporary.style.cssText = 'position:fixed;left:300px;top:300px;width:120px;height:40px';
      document.body.append(temporary);
    });
    await page.locator('kokoda-finder-ui [data-action="create"]').click();
    await selectAt('#temporary-selection-target');
    await page.locator('#temporary-selection-target').evaluate(element => element.remove());
    await page.locator('kokoda-finder-ui .picker-panel').waitFor({ state: 'detached' });

    await page.evaluate(() => previewApply('excluded'));
    if (await page.locator('kokoda-finder-overlay').count()) throw new Error('Excluded mode left decorations');
    await page.evaluate(() => previewApply('highlight'));
    await page.locator('kokoda-finder-ui [data-action="create"]').click();
    await selectAt('#disclose');
    await page.locator('kokoda-finder-ui .picker-panel .primary').click();
    await page.locator('kokoda-finder-ui .generated-close').click();
    await page.evaluate(() => previewApply('off'));
    if (await page.locator('kokoda-finder-overlay').count() || await page.locator('kokoda-finder-ui').count()) throw new Error('Global OFF cleanup failed');
    if (await page.locator('#disclose').getAttribute('data-kokoda-cbf-hidden') !== null) throw new Error('Global OFF did not restore manual hide');

    for (let index = 0; index < 10; index += 1) {
      await page.evaluate(() => previewApply('highlight'));
      await page.evaluate(() => previewApply('normal'));
    }
    if (await page.locator('kokoda-finder-chaos').count() || await page.locator('kokoda-finder-ui').count()) throw new Error('Repeated mode changes leaked chaos or UI hosts');

    await page.evaluate(() => previewApply('highlight', { manualLevel: 2 }));
    await page.locator('kokoda-finder-overlay .beacon').first().waitFor({ state: 'attached' });
    await page.screenshot({ path: path.join(root, 'screenshots', 'level-2.png') });
    if (errors.length) throw new Error(errors.join('\n'));
    console.log(JSON.stringify({
      screenshots: ['level-3-full.png', 'level-3-tiny.png', 'level-2.png'],
      normalLevel1: true,
      highlightLevel3: true,
      chaosHeadlineAndBarrage: true,
      mediumBudgetBounded: true,
      aimingRetreatAndCourtesy: true,
      temporaryQuietMode: true,
      realCloseSuccessConfirmed: true,
      successAnimationConfirmed: true,
      reducedMotionStopsJsEffects: true,
      repeatedModeCleanup: true,
      highlightOffCleansChaos: true,
      xBrandExcluded: true,
      tinyButtonClickable: true,
      selectionClickBlocked: true,
      selectionQuietsChaos: true,
      generatedCloseHidesTarget: true,
      generatedCloseClampedToViewport: true,
      highlightOffPreservesHide: true,
      undoRestoresTarget: true,
      undoPreservesSiteStyleChanges: true,
      escapeRestoresPageInteraction: true,
      removedSelectionCancels: true,
      excludedStopsDecorations: true,
      globalOffCleansAndRestores: true,
      pageErrors: errors
    }, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
