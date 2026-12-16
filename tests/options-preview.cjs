// Renders the options page with a small runtime-message stub and checks its controls.
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
const optionsRoot = path.resolve(process.env.KOKODA_EXTENSION_PATH || root);

(async () => {
  const browser = await chromium.launch({
    ...browserOptions(),
    headless: true,
    args: ['--disable-background-networking', '--no-first-run']
  });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
    // Chrome uses these PNGs on both the extensions page and the toolbar.
    const manifest = require(path.join(optionsRoot, 'manifest.json'));
    assert.deepEqual(manifest.action.default_icon, manifest.icons);
    for (const [size, file] of Object.entries(manifest.icons)) {
      const png = readFileSync(path.join(optionsRoot, file)).toString('base64');
      const pixels = await page.evaluate(async data => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + data;
        await image.decode();
        const { width: w, height: h } = image;
        const ctx = new OffscreenCanvas(w, h).getContext('2d');
        ctx.drawImage(image, 0, 0);
        const alpha = (x, y) => ctx.getImageData(x, y, 1, 1).data[3];
        return [w, h, alpha(0, 0), alpha(w - 1, 0), alpha(0, h - 1), alpha(w - 1, h - 1), alpha(w / 2, h / 2)];
      }, png);
      assert.deepEqual(pixels, [+size, +size, 0, 0, 0, 0, 255], file);
    }
    const errors = [];
    const warnings = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) warnings.push(message.text());
    });
    await page.addInitScript(() => {
      let settings = { enabled: true, manualLevel: 3, commentsEnabled: true, barrageAmount: 96, barrageMode: 'burst', detectionRate: 10, pointerDetectionRate: 16, excludedHosts: ['example.com'], settingsVersion: 5 };
      globalThis.replaceMockSettings = value => { settings = value; };
      globalThis.chrome = { runtime: { sendMessage: async message => {
        (globalThis.settingWrites ||= []).push(message);
        if (message.type === 'SET_GLOBAL_ENABLED') settings = { ...settings, enabled: message.enabled === true };
        if (message.type === 'SET_MANUAL_LEVEL') settings = { ...settings, manualLevel: Number(message.level) };
        if (message.type === 'SET_CHAOS_COMMENTS') settings = { ...settings, commentsEnabled: message.enabled === true };
        if (message.type === 'SET_BARRAGE_AMOUNT') settings = { ...settings, barrageAmount: message.value };
        if (message.type === 'SET_BARRAGE_MODE') settings = { ...settings, barrageMode: message.value };
        if (message.type === 'SET_DETECTION_RATE') settings = { ...settings, detectionRate: message.value };
        if (message.type === 'SET_POINTER_DETECTION_RATE') settings = { ...settings, pointerDetectionRate: message.value };
        if (message.type === 'REMOVE_EXCLUDED_HOST') settings = { ...settings, excludedHosts: settings.excludedHosts.filter(host => host !== message.hostname) };
        return { ok: true, settings };
      } } };
    });
    await page.goto(pathToFileURL(path.join(optionsRoot, 'options.html')).href);
    await page.locator('#enabled').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#enabled').getAttribute('aria-checked'), 'true');
    assert.equal(await page.locator('input[name="manualLevel"]:checked').getAttribute('value'), '3');
    assert.equal(await page.locator('#commentsEnabled').getAttribute('aria-checked'), 'true');
    assert.equal(await page.locator('input[name="barrageDensity"]:checked').getAttribute('value'), 'medium');
    assert.equal(await page.locator('input[name="barrageMode"]:checked').getAttribute('value'), 'burst');
    assert.equal(await page.locator('#excludedHosts code').textContent(), 'example.com');
    assert.equal(await page.locator('#detectionRate').inputValue(), '10');
    assert.equal(await page.locator('#pointerDetectionRate').inputValue(), '16');
    for (const value of ['1', '2', '5', '10']) {
      await page.locator('#detectionRate').selectOption(value);
      await page.waitForFunction(() => !document.querySelector('#detectionRate').disabled);
      assert.equal(await page.locator('#detectionRate').inputValue(), value);
    }
    for (const value of ['0', '2', '4', '8', '16']) {
      await page.locator('#pointerDetectionRate').selectOption(value);
      await page.waitForFunction(() => !document.querySelector('#pointerDetectionRate').disabled);
      assert.equal(await page.locator('#pointerDetectionRate').inputValue(), value);
    }
    await page.locator('label').filter({ hasText: 'LEVEL 2' }).click();
    assert.equal(await page.locator('input[name="manualLevel"]:checked').getAttribute('value'), '2');
    await page.locator('#excludedHosts button').click();
    assert.equal(await page.locator('#excludedHosts code').count(), 0);
    assert.equal(await page.locator('#emptyHosts').isVisible(), true);
    await page.locator('#commentsEnabled').click();
    assert.equal(await page.locator('#commentsEnabled').getAttribute('aria-checked'), 'false');
    await page.locator('label').filter({ hasText: '祭り' }).click();
    assert.equal(await page.locator('input[name="barrageDensity"]:checked').getAttribute('value'), 'festival');
    assert.equal(await page.locator('#barrageAmount').inputValue(), '180');
    const beforeDrag = await page.evaluate(() => settingWrites.filter(item => item.type === 'SET_BARRAGE_AMOUNT').length);
    await page.locator('#barrageAmountRange').evaluate(input => {
      for (const value of [120, 70, 23]) { input.value = String(value); input.dispatchEvent(new Event('input', { bubbles: true })); }
    });
    assert.equal(await page.locator('#barrageAmount').inputValue(), '23');
    assert.equal(await page.evaluate(() => settingWrites.filter(item => item.type === 'SET_BARRAGE_AMOUNT').length), beforeDrag, 'drag preview wrote to storage');
    await page.locator('#barrageAmountRange').dispatchEvent('change');
    await page.waitForFunction(() => !document.querySelector('#barrageAmount').disabled);
    assert.equal(await page.evaluate(() => settingWrites.filter(item => item.type === 'SET_BARRAGE_AMOUNT').length), beforeDrag + 1);
    await page.locator('#barrageAmount').fill('37');
    assert.equal(await page.locator('#barrageAmountRange').inputValue(), '37');
    assert.equal(await page.locator('input[name="barrageDensity"]:checked').count(), 0);
    await page.locator('#barrageAmount').press('Enter');
    await page.waitForFunction(() => !document.querySelector('#barrageAmount').disabled);
    assert.equal(await page.evaluate(() => settingWrites.at(-1).value), 37);
    await page.locator('#barrageAmount').fill('181');
    await page.locator('#barrageAmount').press('Enter');
    assert.equal(await page.locator('#barrageAmount').evaluate(input => input.validity.valid), false);
    assert.equal(await page.evaluate(() => settingWrites.at(-1).value), 37, 'invalid amount was persisted');
    await page.locator('#barrageAmount').fill('0');
    await page.locator('#barrageAmount').press('Enter');
    await page.waitForFunction(() => !document.querySelector('#barrageAmount').disabled);
    assert.equal(await page.locator('#barrageAmountRange').inputValue(), '0');
    await page.locator('#barrageAmountRange').focus();
    await page.keyboard.press('End');
    await page.waitForFunction(() => !document.querySelector('#barrageAmount').disabled);
    assert.equal(await page.locator('#barrageAmount').inputValue(), '180');
    await page.locator('label').filter({ hasText: 'ずっと全力' }).click();
    assert.equal(await page.locator('input[name="barrageMode"]:checked').getAttribute('value'), 'continuous');
    await page.locator('#enabled').click();
    assert.equal(await page.locator('#enabled').getAttribute('aria-checked'), 'false');
    assert.equal(await page.locator('#offNotice').isVisible(), true);
    // Reproduce incomplete/legacy worker replies. These used to write "undefined" to number inputs.
    const recoveryCases = [
      { raw: {}, amount: 96 },
      { raw: { barrageDensity: 'low', level: 2 }, amount: 24 },
      { raw: { barrageDensity: 'medium' }, amount: 96 },
      { raw: { barrageDensity: 'festival' }, amount: 180 },
      { raw: { barrageAmount: 0, barrageDensity: 'festival' }, amount: 0 },
      ...[null, 'undefined', '17', -1, 181].map(barrageAmount => ({ raw: { barrageAmount }, amount: 96 }))
    ];
    for (const { raw, amount } of recoveryCases) {
      const writesBefore = await page.evaluate(() => settingWrites.filter(item => item.type !== 'GET_SETTINGS').length);
      await page.evaluate(async raw => {
        replaceMockSettings({ ...raw, enabled: false, excludedHosts: ['example.com'] });
        await request({ type: 'GET_SETTINGS' });
      }, raw);
      assert.deepEqual(warnings, [], 'missing/legacy settings caused a browser warning');
      assert.equal(await page.locator('#barrageAmount').inputValue(), String(amount));
      assert.equal(await page.locator('#barrageAmountRange').inputValue(), String(amount));
      assert.equal(await page.locator('#enabled').getAttribute('aria-checked'), 'false');
      assert.equal(await page.locator('#excludedHosts code').textContent(), 'example.com');
      assert.equal(await page.locator('#detectionRate').inputValue(), '10');
      assert.equal(await page.locator('#pointerDetectionRate').inputValue(), '16');
      assert.equal(await page.evaluate(() => settingWrites.filter(item => item.type !== 'GET_SETTINGS').length), writesBefore,
        'rendering old preferences must not write defaults back to storage');
    }
    for (const [width, colorScheme] of [[320, 'light'], [375, 'dark'], [680, 'light'], [1280, 'dark']]) {
      await page.setViewportSize({ width, height: 700 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const view = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > innerWidth,
        examples: [...document.querySelectorAll('.level svg')].filter(svg => svg.clientHeight > 40).length,
        rowCount: new Set([...document.querySelectorAll('.level')].map(el => el.offsetTop)).size,
        fill: parseFloat(document.querySelector('#barrageAmountRange').style.getPropertyValue('--fill')),
        dark: getComputedStyle(document.documentElement).backgroundColor === 'rgb(19, 20, 22)'
      }));
      assert.deepEqual(view, { overflow: false, examples: 3, rowCount: width < 660 ? 3 : 1,
        fill: 96 / 180 * 100, dark: colorScheme === 'dark' }, 'responsive settings at ' + width);
    }
    await page.setViewportSize({ width: 900, height: 1000 });
    await page.emulateMedia({ colorScheme: 'light' });
    assert.deepEqual(warnings, [], 'browser emitted a settings warning');
    await page.screenshot({ path: path.join(root, 'screenshots', 'options.png'), fullPage: true });
    if (errors.length) throw new Error(errors.join('\n'));
    console.log(JSON.stringify({ optionsRendered: true, levelChanged: true, chaosSettingsChanged: true, exclusionRemoved: true, offNoticeVisible: true, legacyOrInvalidReplies: recoveryCases.length, consoleWarnings: warnings, pageErrors: errors }, null, 2));
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
