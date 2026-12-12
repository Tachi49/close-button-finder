// Real unpacked MV3 extension, real storage and production content scripts. No extension API mock.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
const extensionRoot = path.resolve(process.env.KOKODA_EXTENSION_PATH || root);
fs.mkdirSync(path.join(root, 'screenshots'), { recursive: true });
(async () => {
  const server = http.createServer((request, response) => {
    const name = new URL(request.url, 'http://localhost').pathname.slice(1);
    if (!['ad-lab.html', 'ad-lab.css', 'ad-lab.js'].includes(name)) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-type': `${name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : 'text/javascript'}; charset=utf-8`, 'cache-control': 'no-store' });
    response.end(fs.readFileSync(path.join(root, name)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoda-ad-lab-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      ...browserOptions(true),
      headless: true, viewport: { width: 1600, height: 1100 },
      args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`, '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run', '--disable-background-networking']
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
    const page = context.pages()[0] || await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [], outbound = [], passed = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (!/^(http:\/\/127\.0\.0\.1:|chrome-extension:)/.test(request.url())) outbound.push(request.url()); });
    const url = `http://127.0.0.1:${server.address().port}/ad-lab.html`;
    let tabId;
    const ui = selector => page.locator(`kokoda-finder-ui ${selector}`);
    async function modeToggle() {
      await worker.evaluate(async id => toggleHighlight(await chrome.tabs.get(id)), tabId);
    }
    async function scenario(name) {
      await page.goto(`${url}?scenario=${name}`);
      await page.bringToFront();
      tabId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
      // FRAME_READY is asynchronous; wait for persisted current-document identity before toolbar action.
      await page.waitForTimeout(350);
      await modeToggle(); await ui('.action-bar').waitFor();
    }
    async function createAt(x, y) {
      await ui('[data-action="create"]').click();
      await page.mouse.click(x, y);
      await ui('.picker-panel .primary').click();
      await ui('.generated-close').last().waitFor();
    }
    async function hideAt(x, y, selector) {
      await createAt(x, y);
      await ui('.generated-close').last().click();
      await page.waitForFunction(selectorValue => getComputedStyle(document.querySelector(selectorValue)).display === 'none', selector);
    }
    async function test(name, fn) { await fn(); passed.push(name); console.log(`PASS ${name}`); }

    await test('fullscreen absorbs clicks, picker cancels safely, generated close restores underlying input', async () => {
      await scenario('full');
      const articleButton = page.locator('[data-article-click]').first();
      const box = await articleButton.boundingBox();
      await page.mouse.click(box.x + 10, box.y + 10);
      assert.equal(await page.locator('#ad-clicks').innerText(), '1');
      assert.equal(await page.locator('#article-clicks').innerText(), '0');
      await ui('[data-action="create"]').click();
      await page.keyboard.press('Escape');
      assert.equal(await ui('.picker-panel').count(), 0);
      assert.equal(await page.locator('#lab-full').count(), 1, 'picker Esc must not invoke site emergency');
      await createAt(30, 260);
      assert.equal(await page.locator('#ad-clicks').innerText(), '1', 'selection activated ad');
      await page.screenshot({ path: path.join(root, 'screenshots', 'ad-lab-full-generated.png') });
      await ui('.generated-close').click();
      assert.equal(await page.locator('#lab-full').evaluate(el => getComputedStyle(el).display), 'none');
      assert.equal(await page.locator('#lab-full').count(), 1, 'hide removed DOM');
      await articleButton.click();
      assert.equal(await page.locator('#article-clicks').innerText(), '1');
      assert.equal(await page.locator('#ad-clicks').innerText(), '1');
      await page.locator('#lab-full').evaluate(el => { el.style.borderColor = 'rgb(1, 2, 3)'; });
      await modeToggle();
      await ui('.action-bar').waitFor({ state: 'detached' });
      assert.equal(await page.locator('#lab-full').evaluate(el => getComputedStyle(el).display), 'none');
      await worker.evaluate(id => chrome.tabs.sendMessage(id, { type: 'UNDO_MANUAL_HIDE' }, { frameId: 0 }), tabId);
      await page.locator('#lab-full').waitFor();
      assert.equal(await page.locator('#lab-full').evaluate(el => el.style.borderColor), 'rgb(1, 2, 3)');
      await page.mouse.click(30, 260);
      assert.equal(await page.locator('#ad-clicks').innerText(), '2');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#lab-full').count(), 0);
    });

    await test('scroll resets animation; hidden ad stays hidden after repeated resets; Undo restores it', async () => {
      await scenario('drop');
      await page.mouse.move(700, 650); await page.mouse.wheel(0, 450); await page.waitForTimeout(1100);
      const before = Number(await page.locator('#drop-resets').innerText());
      assert.ok(before > 0);
      await hideAt(40, 170, '#lab-drop');
      assert.equal(await page.locator('#ad-clicks').innerText(), '0');
      for (const delta of [300, 300, -250, 400]) {
        await page.mouse.move(800, 650); await page.mouse.wheel(0, delta); await page.waitForTimeout(180);
        assert.equal(await page.locator('#lab-drop').evaluate(el => getComputedStyle(el).display), 'none');
      }
      await page.waitForTimeout(1100);
      assert.ok(Number(await page.locator('#drop-resets').innerText()) > before);
      assert.equal(await page.locator('#lab-drop').evaluate(el => getComputedStyle(el).display), 'none');
      assert.equal(await ui('.generated-close').count(), 0);
      await ui('[data-action="undo"]').click();
      await page.locator('#lab-drop').waitFor();
      await page.mouse.wheel(0, -200); await page.waitForTimeout(1100);
      assert.ok(await page.locator('#lab-drop').isVisible());
      await page.screenshot({ path: path.join(root, 'screenshots', 'ad-lab-scroll-restored.png') });
      await hideAt(40, 170, '#lab-drop');
      await worker.evaluate(() => setGlobalEnabled(false));
      await page.locator('#lab-drop').waitFor();
      await ui('.action-bar').waitFor({ state: 'detached' });
      await worker.evaluate(() => setGlobalEnabled(true));
    });

    await test('common ad, modal backdrop and multiple hides support scoped selection and LIFO Undo', async () => {
      await scenario('common');
      const toast = await page.locator('#lab-toast').boundingBox();
      await hideAt(toast.x + 8, toast.y + 65, '#lab-toast');
      await hideAt(20, 1060, '#lab-sticky');
      assert.ok(await page.locator('#lab-inline').isVisible());
      await ui('[data-action="undo"]').click();
      await page.locator('#lab-sticky').waitFor();
      assert.equal(await page.locator('#lab-toast').isVisible(), false);
      await ui('[data-action="undo"]').click();
      await page.locator('#lab-toast').waitFor();
      await page.locator('#lab-toast .native-close').click();
      assert.equal(await page.locator('#lab-toast').count(), 0);
      await scenario('modal');
      await hideAt(30, 250, '#lab-modal');
      await page.locator('[data-article-click]').first().click();
      assert.equal(await page.locator('#article-clicks').innerText(), '1');
      await ui('[data-action="undo"]').click();
      await page.locator('#lab-modal').waitFor();
      await page.locator('#emergency').click();
      assert.equal(await page.locator('.mock-ad').count(), 0);
    });

    await test('mixed stack hides full layer, then moving layer, without exposing hidden layers on scroll', async () => {
      await scenario('mixed');
      await hideAt(30, 350, '#lab-full');
      await page.waitForTimeout(1000);
      await hideAt(40, 170, '#lab-drop');
      await page.mouse.move(800, 650); await page.mouse.wheel(0, 350); await page.waitForTimeout(1100);
      for (const id of ['lab-full', 'lab-drop']) assert.equal(await page.locator(`#${id}`).evaluate(el => getComputedStyle(el).display), 'none');
      assert.equal(await page.locator('.mock-ad').count(), 5);
      await page.locator('#emergency').click();
      assert.equal(await page.locator('.mock-ad').count(), 0);
      await page.locator('[data-scenario="common"]').click();
      await modeToggle();
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(root, 'screenshots', 'ad-lab-overview.png') });
    });
    await test('file URL works without a server; reduced motion and emergency recovery remain usable', async () => {
      const filePage = await context.newPage();
      filePage.on('pageerror', error => errors.push(error.message));
      await filePage.emulateMedia({ reducedMotion: 'reduce' });
      const { pathToFileURL } = require('node:url');
      await filePage.goto(`${pathToFileURL(path.join(root, 'ad-lab.html')).href}?scenario=drop`);
      await filePage.locator('#lab-drop').waitFor();
      assert.equal(await filePage.locator('#lab-drop').evaluate(el => getComputedStyle(el).animationName), 'none');
      await filePage.mouse.wheel(0, 300); await filePage.waitForTimeout(200);
      assert.ok(Number(await filePage.locator('#drop-resets').innerText()) > 0);
      await filePage.locator('#emergency').click();
      assert.equal(await filePage.locator('.mock-ad').count(), 0);
      await filePage.locator('[data-scenario="full"]').click();
      await filePage.keyboard.press('Escape');
      assert.equal(await filePage.locator('.mock-ad').count(), 0);
      await filePage.close();
    });
    assert.deepEqual(errors, []); assert.deepEqual(outbound, []);
    const report = { realExtension: true, browser: context.browser().version(), passed, errors, outboundPageRequests: outbound, toolbarAction: 'worker function, not physical toolbar click' };
    fs.writeFileSync(path.join(root, 'screenshots', 'ad-lab-e2e.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await context?.close(); await new Promise(resolve => server.close(resolve));
    const resolved = fs.realpathSync(profile);
    const relative = path.relative(fs.realpathSync(os.tmpdir()), resolved);
    if (!relative.startsWith('kokoda-ad-lab-') || relative.includes(path.sep)) throw new Error('Unsafe profile path');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
