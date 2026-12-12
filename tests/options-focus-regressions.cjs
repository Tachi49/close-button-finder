'use strict';
// Real DOM and keyboard events; extension transport is mocked. No user profile is used.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(process.env.KOKODA_TEST_ROOT || path.join(__dirname, '..'));
const output = path.resolve(process.env.KOKODA_TEST_OUTPUT || path.join(root, 'screenshots', 'options-focus-regressions'));

(async () => {
  const browser = await chromium.launch({ ...browserOptions(), headless: true,
    args: ['--disable-background-networking', '--no-first-run'] });
  const report = { transport: 'real DOM and keyboard; mocked runtime/storage events', checks: [], errors: [] };
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.addInitScript(() => {
      const listeners = [];
      let data = { enabled: true, manualLevel: 3, commentsEnabled: true, barrageAmount: 96,
        barrageMode: 'burst', detectionRate: 10, pointerDetectionRate: 16,
        excludedHosts: ['a.test', 'b.test', 'c.test'], settingsVersion: 5 };
      globalThis.focusMock = {
        failNext: false, deferNext: false, pending: false,
        state: () => ({ ...data }),
        external(patch) {
          data = { ...data, ...patch };
          const changes = Object.fromEntries(Object.keys(patch).map(key => [key, { newValue: data[key] }]));
          listeners.forEach(listener => listener(changes, 'local'));
        }
      };
      globalThis.chrome = {
        storage: { onChanged: { addListener: listener => listeners.push(listener) } },
        runtime: { sendMessage: async payload => {
          if (payload.type !== 'GET_SETTINGS') {
            if (focusMock.deferNext) {
              focusMock.deferNext = false;
              focusMock.pending = true;
              await new Promise(resolve => { focusMock.release = resolve; });
              focusMock.pending = false;
            } else await new Promise(resolve => setTimeout(resolve, 20));
            if (focusMock.failNext) { focusMock.failNext = false; return { ok: false, reason: 'fixture-save-failure' }; }
            const fields = { SET_GLOBAL_ENABLED: ['enabled', 'enabled'], SET_CHAOS_COMMENTS: ['commentsEnabled', 'enabled'],
              SET_MANUAL_LEVEL: ['manualLevel', 'level'], SET_BARRAGE_AMOUNT: ['barrageAmount', 'value'],
              SET_DETECTION_RATE: ['detectionRate', 'value'], SET_POINTER_DETECTION_RATE: ['pointerDetectionRate', 'value'] };
            if (fields[payload.type]) { const [key, value] = fields[payload.type]; data = { ...data, [key]: payload[value] }; }
            if (payload.type === 'REMOVE_EXCLUDED_HOST') data = { ...data, excludedHosts: data.excludedHosts.filter(host => host !== payload.hostname) };
          }
          return { ok: true, settings: data };
        } }
      };
    });
    const url = pathToFileURL(path.join(root, 'options.html')).href;
    async function reset() {
      await page.goto(url);
      await page.waitForFunction(() => !document.querySelector('#enabled').disabled);
    }
    const settled = () => page.waitForFunction(() => !document.querySelector('#enabled').disabled);
    const focused = selector => page.locator(selector).evaluate(el => document.activeElement === el);
    async function test(name, callback) {
      await reset();
      try { await callback(); report.checks.push({ name, pass: true }); }
      catch (error) { report.checks.push({ name, pass: false, error: String(error.message) }); }
    }
    await test('repeated-keyboard-switch-changes-retain-focus', async () => {
      for (const selector of ['#enabled', '#commentsEnabled']) {
        await page.locator(selector).focus();
        for (const expected of ['false', 'true']) {
          await page.keyboard.press('Space'); await settled();
          assert.equal(await page.locator(selector).getAttribute('aria-checked'), expected);
          assert.equal(await focused(selector), true, `${selector} lost keyboard focus`);
        }
      }
    });
    await test('numeric-commits-retain-focus-for-next-edit', async () => {
      for (const value of [17, 23]) {
        await page.locator('#barrageAmount').fill(String(value));
        await page.keyboard.press('Enter'); await settled();
        assert.equal(await page.evaluate(() => focusMock.state().barrageAmount), value);
        assert.equal(await focused('#barrageAmount'), true);
      }
    });
    await test('radio-and-select-keyboard-changes-retain-focus', async () => {
      await page.locator('input[name="manualLevel"][value="3"]').focus();
      await page.keyboard.press('ArrowLeft'); await settled();
      assert.equal(await focused('input[name="manualLevel"][value="2"]'), true);
      await page.locator('#detectionRate').focus();
      await page.keyboard.press('ArrowUp'); await settled();
      assert.equal(await focused('#detectionRate'), true);
      assert.equal(await page.evaluate(() => focusMock.state().detectionRate), 5);
    });
    await test('failed-save-restores-value-and-control-focus', async () => {
      await page.evaluate(() => { focusMock.failNext = true; });
      await page.locator('#commentsEnabled').focus();
      await page.keyboard.press('Space'); await settled();
      assert.equal(await page.locator('#commentsEnabled').getAttribute('aria-checked'), 'true');
      assert.equal(await page.locator('#message').textContent(), 'fixture-save-failure');
      assert.equal(await focused('#commentsEnabled'), true);
    });
    await test('delayed-save-does-not-steal-new-focus', async () => {
      await page.evaluate(() => { focusMock.deferNext = true; });
      await page.locator('#commentsEnabled').focus(); await page.keyboard.press('Space');
      await page.waitForFunction(() => focusMock.pending);
      await page.locator('a[href="privacy.html"]').focus();
      await page.evaluate(() => focusMock.release()); await settled();
      assert.equal(await focused('a[href="privacy.html"]'), true);
    });
    await test('remove-middle-then-last-row-retains-nearest-row-focus', async () => {
      await page.locator('#excludedHosts button').nth(1).focus();
      await page.keyboard.press('Enter'); await settled();
      assert.equal(await focused('#excludedHosts li:last-child button'), true);
      assert.equal(await page.locator('#excludedHosts li:last-child code').textContent(), 'c.test');
      await page.keyboard.press('Enter'); await settled();
      assert.equal(await focused('#excludedHosts button'), true);
      assert.equal(await page.locator('#excludedHosts code').textContent(), 'a.test');
    });
    await test('remove-final-host-focuses-empty-list-message', async () => {
      await page.evaluate(() => focusMock.external({ excludedHosts: ['a.test'] }));
      await page.waitForFunction(() => document.querySelectorAll('#excludedHosts button').length === 1);
      await page.locator('#excludedHosts button').focus(); await page.keyboard.press('Enter'); await settled();
      assert.equal(await page.locator('#excludedHosts button').count(), 0);
      assert.equal(await focused('#emptyHosts'), true);
    });
    await test('external-update-preserves-the-focused-host', async () => {
      await page.locator('#excludedHosts button').nth(1).focus();
      await page.evaluate(() => focusMock.external({ manualLevel: 2 }));
      await page.waitForFunction(() => document.querySelector('input[name="manualLevel"]:checked').value === '2');
      assert.equal(await focused('#excludedHosts li:nth-child(2) button'), true);
    });
    await test('external-addition-keeps-focus-out-of-hidden-empty-message', async () => {
      await page.evaluate(() => focusMock.external({ excludedHosts: ['a.test'] }));
      await page.waitForFunction(() => document.querySelectorAll('#excludedHosts button').length === 1);
      await page.locator('#excludedHosts button').focus(); await page.keyboard.press('Enter'); await settled();
      assert.equal(await focused('#emptyHosts'), true);
      await page.evaluate(() => focusMock.external({ excludedHosts: ['b.test'] }));
      await page.waitForFunction(() => document.querySelectorAll('#excludedHosts button').length === 1);
      assert.equal(await focused('#excludedHosts button'), true);
    });
    await test('external-host-removal-focuses-nearest-surviving-row', async () => {
      await page.locator('#excludedHosts button').nth(1).focus();
      await page.evaluate(() => focusMock.external({ excludedHosts: ['a.test', 'c.test'] }));
      await page.waitForFunction(() => document.querySelectorAll('#excludedHosts button').length === 2);
      assert.equal(await focused('#excludedHosts li:last-child button'), true);
    });
    await test('failed-host-removal-restores-same-host-focus', async () => {
      await page.evaluate(() => { focusMock.failNext = true; });
      await page.locator('#excludedHosts button').nth(1).focus(); await page.keyboard.press('Enter'); await settled();
      assert.equal(await page.locator('#excludedHosts button').count(), 3);
      assert.equal(await focused('#excludedHosts li:nth-child(2) button'), true);
    });
    report.status = report.checks.every(check => check.pass) && !report.errors.length ? 'passed' : 'failed';
    if (report.status === 'failed') process.exitCode = 1;
  } finally {
    await browser.close();
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
