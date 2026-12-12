// Loads the unpacked extension into an isolated Chrome profile and exercises real extension APIs.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
const extensionRoot = path.resolve(process.env.KOKODA_EXTENSION_PATH || root);
fs.mkdirSync(path.join(root, 'screenshots'), { recursive: true });
const extensionBrowserPath = process.env.KOKODA_CHROME_PATH || 'bundled Chromium';

function serveFile(response, filename) {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(fs.readFileSync(path.join(__dirname, filename)));
}

(async () => {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/e2e.html') return serveFile(response, 'e2e-page.html');
    if (pathname === '/frame.html') return serveFile(response, 'e2e-frame.html');
    response.writeHead(404); response.end('not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoda-extension-e2e-'));
  const context = await chromium.launchPersistentContext(profile, {
    ...browserOptions(true),
    headless: true,
    args: [
      `--disable-extensions-except=${extensionRoot}`,
      `--load-extension=${extensionRoot}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      '--no-first-run',
      '--disable-background-networking'
    ]
  });

  try {
    let workers = context.serviceWorkers();
    let worker;
    try {
      worker = workers[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
    } catch (error) {
      if (process.env.KOKODA_ALLOW_EXTENSION_SKIP !== '1') throw error;
      console.log(JSON.stringify({
        skipped: true,
        reason: `The selected browser did not allow --load-extension; no extension service worker was created: ${extensionBrowserPath}`
      }, null, 2));
      return;
    }
    assert.match(worker.url(), /^chrome-extension:\/\//);
    const extensionId = new URL(worker.url()).hostname;
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));

    const page = context.pages()[0] || await context.newPage();
    const runtimeSession = await context.newCDPSession(page);
    const executionContexts = new Map();
    runtimeSession.on('Runtime.executionContextCreated', ({ context }) => executionContexts.set(context.id, context));
    await runtimeSession.send('Runtime.enable');
    async function selectAt(selector) {
      await page.locator(selector).scrollIntoViewIfNeeded();
      const box = await page.locator(selector).boundingBox();
      await page.mouse.click(box.x + 12, box.y + 12);
    }
    await page.goto(`http://127.0.0.1:${port}/e2e.html?port=${port}`);
    await page.locator('kokoda-finder-overlay .beacon[data-level="1"]').first().waitFor({ state: 'attached' });
    assert.equal(await page.locator('kokoda-finder-overlay .beacon[data-level="1"]').count(), 1, 'normal mode should only highlight contextual close');
    await page.waitForFunction(() => {
      const ring = document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelector('.ring');
      return ring && getComputedStyle(ring).borderTopStyle === 'solid';
    });
    const frame = page.frameLocator('#cross-frame');
    await frame.locator('kokoda-finder-overlay .beacon[data-level="1"]').first().waitFor({ state: 'attached' });

    // Inspect the same public DOM and resource timing entries available to the fixture.
    async function checkPrivateStyles(scope, expectedHosts) {
      const result = await scope.evaluate(() => {
        const hosts = [...document.querySelectorAll('kokoda-finder-overlay,kokoda-finder-ui,kokoda-finder-chaos')];
        const privateSheets = hosts.every(host => {
          const root = host.shadowRoot;
          const [sheet] = root.adoptedStyleSheets;
          return root.adoptedStyleSheets.length === 1 && sheet.href === null && sheet.cssRules.length > 0 &&
            !root.querySelector('link') && !root.innerHTML.includes('chrome-extension://');
        });
        const resourceURLs = performance.getEntriesByType('resource').filter(e => e.name.startsWith('chrome-extension:')).length;
        return { hosts: hosts.length, privateSheets, resourceURLs };
      });
      assert.deepEqual(result, { hosts: expectedHosts, privateSheets: true, resourceURLs: 0 });
    }
    await checkPrivateStyles(page, 1);
    await checkPrivateStyles(page.frames().find(f => f.parentFrame()), 1);

    let contentContext;
    for (const candidate of executionContexts.values()) {
      if (candidate.auxData?.isDefault) continue;
      const result = await runtimeSession.send('Runtime.evaluate', { contextId: candidate.id, expression: 'globalThis.chrome?.runtime?.id', returnByValue: true }).catch(() => null);
      if (result?.result?.value === extensionId) { contentContext = candidate.id; break; }
    }
    assert.ok(contentContext, 'Could not locate production extension isolated world');
    const boundary = await runtimeSession.send('Runtime.evaluate', { contextId: contentContext, awaitPromise: true, returnByValue: true,
      expression: `(async () => {
        let storageDenied = false;
        try { await chrome.storage.local.get(null); } catch { storageDenied = true; }
        const read = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
        const write = await chrome.runtime.sendMessage({ type: 'SET_GLOBAL_ENABLED', enabled: false });
        return { storageDenied, read: read.reason, write: write.reason };
      })()` });
    assert.deepEqual(boundary.result.value, { storageDenied: true, read: 'unauthorized', write: 'unauthorized' });

    await page.bringToFront();
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
    await worker.evaluate(async id => {
      const tab = await chrome.tabs.get(id);
      await toggleHighlight(tab);
    }, tabId);
    await page.locator('kokoda-finder-ui .action-bar').waitFor({ state: 'attached' });
    await page.locator('kokoda-finder-overlay .beacon[data-level="3"]').first().waitFor({ state: 'attached' });
    await page.locator('kokoda-finder-chaos').waitFor({ state: 'attached' });
    assert.equal(await page.locator('kokoda-finder-chaos').count(), 1, 'top frame should own one chaos layer');
    assert.equal(await frame.locator('kokoda-finder-chaos').count(), 0, 'iframe created a duplicate chaos layer');
    assert.equal(await worker.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId), '強調');
    // Verify visible hold time, not just a longer removal timer: old CSS faded at 1.1s.
    const foundHeadline = page.locator('kokoda-finder-chaos .headline-found');
    await foundHeadline.waitFor({ state: 'attached' });
    await page.waitForTimeout(1700);
    assert.ok(await foundHeadline.evaluate(element => Number(getComputedStyle(element).opacity)) > .9,
      'headline faded before the extended hold time');
    await foundHeadline.waitFor({ state: 'detached', timeout: 2000 });
    await checkPrivateStyles(page, 3);
    await checkPrivateStyles(page.frames().find(f => f.parentFrame()), 1);
    await page.screenshot({ path: path.join(root, 'screenshots', 'review-real-extension.png') });

    // Prove a real worker restart by losing a worker-global marker while session state survives.
    const wakePage = await context.newPage();
    await wakePage.goto(`chrome-extension://${extensionId}/options.html`);
    async function setAmount(value) {
      await wakePage.locator('#barrageAmount').fill(String(value));
      await wakePage.locator('#barrageAmount').press('Enter');
      await wakePage.waitForFunction(async expected =>
        (await chrome.storage.local.get('barrageAmount')).barrageAmount === expected && !document.querySelector('#barrageAmount').disabled, value);
    }
    await setAmount(17);
    assert.equal(await wakePage.locator('#barrageAmountRange').inputValue(), '17');
    await wakePage.reload();
    await wakePage.waitForFunction(() => document.querySelector('#barrageAmount').value === '17');
    await page.bringToFront();
    await worker.evaluate(async id => { const tab = await chrome.tabs.get(id); await toggleHighlight(tab); await toggleHighlight(tab); }, tabId);
    await page.locator('kokoda-finder-chaos .danmaku').first().waitFor({ state: 'attached' });
    for (let i = 0; i < 6; i++) {
      assert.ok(await page.locator('kokoda-finder-chaos .danmaku').count() <= 17);
      await page.waitForTimeout(250);
    }
    await setAmount(0);
    await page.bringToFront();
    await page.waitForFunction(() => !document.querySelector('kokoda-finder-chaos')?.shadowRoot.querySelector('.danmaku,.confetti'));
    assert.ok(await page.locator('kokoda-finder-overlay .beacon').count() > 0, 'zero amount removed close guidance');
    await setAmount(73);
    await wakePage.locator('#detectionRate').selectOption('5');
    await wakePage.waitForFunction(() => !document.querySelector('#detectionRate').disabled);
    await wakePage.locator('#pointerDetectionRate').selectOption('8');
    await wakePage.waitForFunction(() => !document.querySelector('#pointerDetectionRate').disabled);
    await wakePage.locator('#chaosSettings').screenshot({ path: path.join(root, 'screenshots', 'options-amount-real.png') });
    await worker.evaluate(() => { globalThis.__restartMarker = 'old-worker'; });
    const restartSession = await context.newCDPSession(wakePage);
    await restartSession.send('ServiceWorker.enable');
    await restartSession.send('ServiceWorker.stopAllWorkers');
    assert.equal((await wakePage.evaluate(() => chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }))).ok, true);
    worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    assert.equal(await worker.evaluate(() => typeof globalThis.__restartMarker), 'undefined', 'worker realm did not restart');
    assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('barrageAmount')).barrageAmount), 73);
    assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get(['detectionRate', 'pointerDetectionRate'])), { detectionRate: 5, pointerDetectionRate: 8 });
    await worker.evaluate(() => refreshAllTabs());
    assert.equal(await worker.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId), '強調');
    assert.equal(await page.locator('kokoda-finder-ui .action-bar').count(), 1);
    await wakePage.close();

    const secondPage = await context.newPage();
    await secondPage.goto(`http://127.0.0.1:${port}/e2e.html?port=${port}&tab=2`);
    await secondPage.locator('kokoda-finder-overlay .beacon[data-level="1"]').first().waitFor({ state: 'attached' });
    assert.equal(await secondPage.locator('kokoda-finder-ui .action-bar').count(), 0, 'highlight leaked to another tab');

    await worker.evaluate(() => setHostExcluded('127.0.0.1', true));
    await page.locator('kokoda-finder-overlay').waitFor({ state: 'detached' });
    await page.locator('kokoda-finder-chaos').waitFor({ state: 'detached' });
    await frame.locator('kokoda-finder-overlay').waitFor({ state: 'detached' });
    assert.equal(await worker.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId), '除外');
    await page.evaluate(() => window.addDynamicFrame());
    const dynamicFrame = page.frameLocator('#dynamic-frame');
    await page.locator('#dynamic-frame').scrollIntoViewIfNeeded();
    await dynamicFrame.locator('body').waitFor({ state: 'visible' });
    await page.waitForTimeout(300);
    assert.equal(await dynamicFrame.locator('kokoda-finder-overlay').count(), 0, 'late iframe ignored top exclusion');

    await worker.evaluate(async id => {
      const tab = await chrome.tabs.get(id);
      await toggleHighlight(tab);
    }, tabId);
    await page.locator('kokoda-finder-ui .action-bar').waitFor({ state: 'attached' });
    await page.locator('#cross-frame').scrollIntoViewIfNeeded();
    await frame.locator('kokoda-finder-overlay .beacon[data-level="3"]').first().waitFor({ state: 'attached' });
    await page.locator('#dynamic-frame').scrollIntoViewIfNeeded();
    await dynamicFrame.locator('kokoda-finder-overlay .beacon[data-level="3"]').first().waitFor({ state: 'attached' });

    // Quiet is tab/document state and must reach existing and newly injected frames.
    await page.locator('kokoda-finder-ui [data-action="quiet"]').click();
    await dynamicFrame.locator('kokoda-finder-overlay[data-quiet]').waitFor({ state: 'attached' });
    await page.locator('#cross-frame').scrollIntoViewIfNeeded();
    await frame.locator('kokoda-finder-overlay[data-quiet]').waitFor({ state: 'attached' });
    await page.locator('kokoda-finder-ui [data-action="quiet"]').click();
    await page.waitForFunction(() => document.querySelector('kokoda-finder-ui').shadowRoot.querySelector('[data-action="quiet"]').getAttribute('aria-pressed') === 'false');
    await frame.locator('.close').click();
    await page.locator('kokoda-finder-chaos .headline-success').waitFor({ state: 'attached' });

    const beforeUrl = page.url();
    await page.locator('kokoda-finder-ui [data-action="create"]').click();
    await selectAt('#select-target');
    assert.equal(await page.evaluate(() => window.linkActivations), 0, 'selection activated link');
    assert.equal(page.url(), beforeUrl, 'selection navigated the page');
    await page.locator('kokoda-finder-ui .picker-panel .primary').click();
    await page.evaluate(() => document.querySelector('kokoda-finder-ui').shadowRoot.querySelector('.generated-close').click());
    assert.equal(await page.locator('#select-target').getAttribute('data-kokoda-cbf-hidden'), null, 'page synthetic click hid content');
    await page.locator('kokoda-finder-ui .generated-close').click();
    assert.notEqual(await page.locator('#select-target').getAttribute('data-kokoda-cbf-hidden'), null);

    await worker.evaluate(async id => {
      const tab = await chrome.tabs.get(id);
      await toggleHighlight(tab);
    }, tabId);
    await page.locator('kokoda-finder-ui').waitFor({ state: 'detached' });
    assert.notEqual(await page.locator('#select-target').getAttribute('data-kokoda-cbf-hidden'), null, 'highlight off removed manual hide');
    await worker.evaluate(id => chrome.tabs.sendMessage(id, { type: 'UNDO_MANUAL_HIDE' }, { frameId: 0 }), tabId);
    assert.equal(await page.locator('#select-target').getAttribute('data-kokoda-cbf-hidden'), null, 'undo failed');

    await worker.evaluate(async id => {
      const tab = await chrome.tabs.get(id);
      await toggleHighlight(tab);
    }, tabId);
    await page.locator('kokoda-finder-ui [data-action="create"]').click();
    await selectAt('#select-target');
    await page.locator('kokoda-finder-ui .picker-panel .primary').click();
    await page.locator('kokoda-finder-ui .generated-close').click();
    await worker.evaluate(() => setGlobalEnabled(false));
    await page.locator('kokoda-finder-ui').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#select-target').getAttribute('data-kokoda-cbf-hidden'), null, 'global OFF did not restore hide');
    assert.equal(await worker.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId), 'OFF');

    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    assert.equal(await options.locator('#enabled').getAttribute('aria-checked'), 'false');
    assert.equal(await options.locator('#offNotice').isVisible(), true);
    await options.locator('#enabled').click();
    await options.waitForFunction(() => document.querySelector('#enabled').getAttribute('aria-checked') === 'true');
    assert.equal(await options.locator('#enabled').getAttribute('aria-checked'), 'true');
    assert.equal(await options.locator('#excludedHosts code').first().textContent(), '127.0.0.1');
    await worker.evaluate(() => setChaosSetting({ commentsEnabled: false }));
    await options.waitForFunction(() => document.querySelector('#commentsEnabled').getAttribute('aria-checked') === 'false');
    await worker.evaluate(() => setHostExcluded('127.0.0.1', false));
    await worker.evaluate(async id => toggleHighlight(await chrome.tabs.get(id)), tabId);
    await page.locator('kokoda-finder-ui').waitFor({ state: 'attached' });
    await page.reload();
    await page.locator('kokoda-finder-overlay .beacon[data-level="1"]').first().waitFor({ state: 'attached' });
    assert.equal(await page.locator('kokoda-finder-ui').count(), 0);
    assert.equal(await worker.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId), '通常');

    // Reset through the real options UI; revisions must not rewind and prevent OFF cleanup.
    await worker.evaluate(async id => toggleHighlight(await chrome.tabs.get(id)), tabId);
    await page.locator('kokoda-finder-ui [data-action="create"]').click();
    await selectAt('#select-target');
    await page.locator('kokoda-finder-ui .picker-panel .primary').click();
    await page.locator('kokoda-finder-ui .generated-close').click();
    await worker.evaluate(() => setHostExcluded('private.example', true));
    options.once('dialog', dialog => dialog.accept());
    await options.locator('#resetSettings').click();
    await options.waitForFunction(() => document.querySelector('#enabled').getAttribute('aria-checked') === 'false');
    await page.waitForFunction(() => !document.querySelector('#select-target').hasAttribute('data-kokoda-cbf-hidden'));
    await page.locator('kokoda-finder-ui').waitFor({ state: 'detached' });
    const saved = await worker.evaluate(() => chrome.storage.local.get(null));
    assert.deepEqual(saved.excludedHosts, []);
    assert.equal(saved.enabled, false);
    assert.deepEqual(Object.keys(saved).sort(), ['enabled','manualLevel','commentsEnabled','barrageAmount','barrageMode','detectionRate','pointerDetectionRate','excludedHosts','settingsVersion'].sort());
    await options.locator('a[href="privacy.html"]').click();
    await options.locator('h1').waitFor();
    assert.ok((await options.locator('body').innerText()).includes('Tachi'));

    if (errors.length) throw new Error(errors.join('\n'));
    const report = {
      realExtensionLoaded: true,
      extendedHeadlineVisibleAndRemoved: true,
      numericAmountUiPersistenceAndLiveBudget: true,
      trustedStorageAndSettingsBoundary: true,
      syntheticClickRejected: true,
      dataResetRestoredHiddenContent: true,
      privacyPageLoaded: true,
      chromeExecutable: extensionBrowserPath,
      stylesLoadedWithPageCsp: true,
      privateStylesWithoutURLs: true,
      extensionId,
      normalLevel1: true,
      tabScopedHighlight: true,
      badgeStates: true,
      topHostnameExclusionReachedCrossOriginFrames: true,
      lateIframeStartedExcluded: true,
      excludedSiteManualHighlight: true,
      topFrameChaosSingleton: true,
      quietReachedCrossOriginFrames: true,
      crossOriginCloseSuccess: true,
      actualServiceWorkerRestart: true,
      liveOptionsSync: true,
      reloadClearedHighlight: true,
      browserVersion: context.browser()?.version() || 'unknown',
      selectionBlockedLink: true,
      generatedCloseAndUndo: true,
      globalOffRestoredAndCleaned: true,
      optionsPage: true,
      pageErrors: errors
    };
    fs.writeFileSync(path.join(root, 'screenshots', 'extension-e2e.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await context.close();
    await new Promise(resolve => server.close(resolve));
    const resolvedProfile = fs.realpathSync(profile);
    const relativeProfile = path.relative(fs.realpathSync(os.tmpdir()), resolvedProfile);
    if (!relativeProfile.startsWith('kokoda-extension-e2e-') || relativeProfile.includes(path.sep)) throw new Error('Unsafe temporary profile cleanup path');
    fs.rmSync(resolvedProfile, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
