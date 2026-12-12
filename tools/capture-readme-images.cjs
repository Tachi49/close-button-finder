'use strict';
// Captures the README screenshots from the real unpacked extension and renders the
// GitHub social preview. Rerunnable: every run uses a fresh temporary profile that
// is deleted at the end, and overwrites the PNGs in docs/images/.
//
//   node tools/capture-readme-images.cjs
//
// Only local pages are opened: demo pages served from a 127.0.0.1 server started
// here, the extension's own options page, and tools/social-preview.html (file://).
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, browserOptions } = require('../tests/browser.cjs');

const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'docs', 'images');
const viewport = { width: 1280, height: 800 };
const profilePrefix = 'kokoda-readme-images-';
const barrageAmount = 10;

// A generic, brand-free demo site. Article text is placeholder bars, not real content.
const pageStyle = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Yu Gothic UI', 'Meiryo', 'Segoe UI', sans-serif; background: #f4f1ea; color: #2a2730; }
  .site-header { display: flex; align-items: center; gap: 28px; padding: 18px 48px; background: #2f3a56; color: #fff; }
  .logo { font-size: 22px; font-weight: 800; letter-spacing: .04em; }
  .nav { display: flex; gap: 20px; font-size: 14px; opacity: .85; }
  .layout { display: grid; grid-template-columns: 1fr 300px; gap: 32px; max-width: 1180px; margin: 32px auto; padding: 0 24px; }
  article { background: #fff; border-radius: 10px; padding: 32px 40px; box-shadow: 0 1px 3px #0001; }
  article h1 { margin: 0 0 8px; font-size: 30px; }
  .meta { color: #8a8590; font-size: 13px; margin-bottom: 22px; }
  .hero { height: 190px; border-radius: 8px; background: linear-gradient(135deg, #b9d3e8, #d9c8e8); margin-bottom: 24px; }
  .line { height: 12px; border-radius: 6px; background: #e3dfe7; margin: 13px 0; }
  .line.short { width: 62%; }
  aside .card { background: #fff; border-radius: 10px; padding: 20px; margin-bottom: 20px; box-shadow: 0 1px 3px #0001; }
  aside h2 { margin: 0 0 10px; font-size: 16px; }
`;
const articleBody = `
  <article>
    <h1>週末に試したい、かんたん作り置きレシピ</h1>
    <div class="meta">サンプルマガジン編集部 ・ 5分で読めます</div>
    <div class="hero"></div>
    ${'<div class="line"></div>'.repeat(4)}<div class="line short"></div>
    ${'<div class="line"></div>'.repeat(5)}<div class="line short"></div>
    ${'<div class="line"></div>'.repeat(4)}
  </article>`;
const sidebar = `<aside><div class="card"><h2>人気の記事</h2>${'<div class="line"></div>'.repeat(5)}</div>
  <div class="card"><h2>カテゴリー</h2>${'<div class="line short"></div>'.repeat(4)}</div></aside>`;
const header = `<header class="site-header"><span class="logo">SAMPLE MAGAZINE</span>
  <nav class="nav"><span>ニュース</span><span>くらし</span><span>レシピ</span><span>コラム</span></nav></header>`;

// Pop-up with a deliberately tiny close button.
const guidePage = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>Demo</title><style>${pageStyle}
  .overlay { position: fixed; inset: 0; background: #1d1a2699; display: grid; place-items: center; }
  .popup { position: relative; width: 470px; padding: 34px 38px 30px; border-radius: 14px; background: #fff; text-align: center; box-shadow: 0 20px 60px #0006; }
  .popup .badge { display: inline-block; padding: 4px 12px; border-radius: 99px; background: #ffe4ec; color: #c8164a; font-weight: 800; font-size: 13px; }
  .popup h2 { margin: 14px 0 8px; font-size: 26px; }
  .popup p { margin: 0 0 20px; color: #6b6672; }
  .popup .cta { display: block; width: 100%; padding: 15px; border: 0; border-radius: 10px; background: #e8455f; color: #fff; font: 800 18px inherit; font-family: inherit; }
  .popup .later { margin-top: 12px; font-size: 12px; color: #aaa4b0; }
  .tiny-close { position: absolute; top: 6px; right: 6px; width: 12px; height: 12px; padding: 0; border: 0; background: none; color: #c9c4cc; font-size: 11px; line-height: 12px; cursor: pointer; }
</style></head><body>${header}<div class="layout">${articleBody}${sidebar}</div>
<div class="overlay"><div class="popup" role="dialog" aria-label="キャンペーンのお知らせ">
  <button class="tiny-close" aria-label="閉じる">×</button>
  <span class="badge">期間限定</span>
  <h2>今だけ!! 会員登録で<br>特典クーポンをプレゼント</h2>
  <p>閉じるボタンは、とても小さいところにあります。</p>
  <button class="cta" type="button">今すぐ登録する</button>
  <div class="later">※ これはデモ用の架空のポップアップです</div>
</div></div></body></html>`;

// A banner with no close button at all: the user makes one with "×を作る".
const makeXPage = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>Demo</title><style>${pageStyle}
  .layout { margin-bottom: 0; }
  .banner { position: fixed; left: 50%; bottom: 96px; translate: -50% 0; width: 760px; display: flex; align-items: center; gap: 22px;
    padding: 22px 28px; border-radius: 14px; background: linear-gradient(120deg, #ffcf4a, #ff8a5b); color: #3a1d12; box-shadow: 0 10px 30px #0004; }
  .banner .tag { position: absolute; top: 8px; left: 12px; font-size: 11px; opacity: .7; }
  .banner .art { flex: none; width: 92px; height: 92px; border-radius: 12px; background: #fff7; }
  .banner h2 { margin: 0 0 6px; font-size: 24px; }
  .banner p { margin: 0; font-size: 14px; }
</style></head><body>${header}<div class="layout">${articleBody}${sidebar}</div>
<div class="banner" id="banner"><span class="tag">広告（デモ）</span><div class="art"></div>
  <div><h2>閉じるボタンのない広告枠</h2><p>画面の下にずっと居座る、架空のデモ広告です。</p></div></div>
</body></html>`;

function servePage(response, html) {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(html);
}

async function captureExtensionShots(port) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), profilePrefix));
  const context = await chromium.launchPersistentContext(profile, {
    ...browserOptions(true),
    headless: true,
    viewport,
    deviceScaleFactor: 1,
    args: [
      `--disable-extensions-except=${root}`,
      `--load-extension=${root}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      '--no-first-run',
      '--disable-background-networking'
    ]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extensionId = new URL(worker.url()).hostname;
    const page = context.pages()[0] || await context.newPage();
    await page.setViewportSize(viewport);

    // Same path as clicking the toolbar icon (chrome.action.onClicked -> toggleHighlight).
    async function clickToolbarIcon() {
      await page.bringToFront();
      await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        await toggleHighlight(tab);
      });
    }
    async function waitForHeadlinesGone() {
      await page.waitForFunction(() => !document.querySelector('kokoda-finder-chaos')?.shadowRoot?.querySelector('.headline'), null, { timeout: 15000 });
    }

    // The default barrage (96) covers the whole page in a still image. Lower it through
    // the options page, as a user would, so the arrows and the × stay readable.
    const settings = await context.newPage();
    await settings.goto(`chrome-extension://${extensionId}/options.html`);
    await settings.locator('#barrageAmount').fill(String(barrageAmount));
    await settings.locator('#barrageAmount').press('Enter');
    await settings.waitForFunction(async expected =>
      (await chrome.storage.local.get('barrageAmount')).barrageAmount === expected && !document.querySelector('#barrageAmount').disabled, barrageAmount);
    await settings.close();

    // 1. Manual LEVEL 3 guidance on a tiny ×.
    await page.goto(`http://127.0.0.1:${port}/guide.html`);
    await page.locator('kokoda-finder-overlay .beacon[data-level="1"]').first().waitFor({ state: 'attached' });
    await clickToolbarIcon();
    await page.locator('kokoda-finder-ui .action-bar').waitFor({ state: 'attached' });
    await page.locator('kokoda-finder-overlay .beacon[data-level="3"]').first().waitFor({ state: 'attached' });
    await page.mouse.move(40, 760);
    await waitForHeadlinesGone();
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(outDir, 'screenshot-guide.png') });
    await clickToolbarIcon();
    await page.locator('kokoda-finder-ui').waitFor({ state: 'detached' });

    // 2. "×を作る": select the banner, then create the big ×.
    await page.goto(`http://127.0.0.1:${port}/make-x.html`);
    await page.waitForTimeout(500);
    await clickToolbarIcon();
    await page.locator('kokoda-finder-ui [data-action="create"]').click();
    await page.locator('kokoda-finder-ui .picker-panel').waitFor({ state: 'attached' });
    const box = await page.locator('#banner').boundingBox();
    await page.mouse.move(box.x + box.width - 30, box.y + 14);
    await page.mouse.click(box.x + box.width - 30, box.y + 14);
    await page.waitForFunction(() => {
      const panel = document.querySelector('kokoda-finder-ui')?.shadowRoot?.querySelector('.picker-panel');
      return panel && /div/.test(panel.textContent) && panel.querySelector('.primary');
    });
    const selected = await page.evaluate(() => document.querySelector('kokoda-finder-ui').shadowRoot.querySelector('.picker-description').textContent);
    await page.locator('kokoda-finder-ui .picker-panel .primary').click();
    await page.locator('kokoda-finder-ui .generated-close').waitFor({ state: 'attached' });
    await page.mouse.move(40, 300);
    await waitForHeadlinesGone();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(outDir, 'screenshot-make-x.png') });

    // 3. Options page.
    const options = await context.newPage();
    await options.setViewportSize(viewport);
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await options.waitForFunction(() => document.querySelector('#enabled')?.getAttribute('aria-checked') === 'true');
    // Show the default amount again in the options screenshot.
    await options.locator('#barrageAmount').fill('96');
    await options.locator('#barrageAmount').press('Enter');
    await options.waitForFunction(async () =>
      (await chrome.storage.local.get('barrageAmount')).barrageAmount === 96 && !document.querySelector('#barrageAmount').disabled);
    await options.locator('#barrageAmount').blur();
    await options.evaluate(() => window.scrollTo(0, 0));
    await options.waitForTimeout(500);
    await options.screenshot({ path: path.join(outDir, 'screenshot-options.png') });
    const optionsText = await options.locator('body').innerText();
    return { extensionId, selected, optionsShowsExtensionId: optionsText.includes(extensionId) };
  } finally {
    await context.close();
    const resolved = fs.realpathSync(profile);
    const relative = path.relative(fs.realpathSync(os.tmpdir()), resolved);
    if (!relative.startsWith(profilePrefix) || relative.includes(path.sep)) throw new Error('Unsafe temporary profile cleanup path');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

async function renderSocialPreview() {
  // Plain browser without the extension, so the design's own × is not decorated.
  const browser = await chromium.launch({ ...browserOptions(false), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(path.join(__dirname, 'social-preview.html')).href);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth > 0));
    await page.screenshot({ path: path.join(outDir, 'social-preview.png'), clip: { x: 0, y: 0, width: 1280, height: 640 } });
  } finally {
    await browser.close();
  }
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/guide.html') return servePage(response, guidePage);
    if (pathname === '/make-x.html') return servePage(response, makeXPage);
    response.writeHead(404); response.end('not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let info;
  try {
    info = await captureExtensionShots(server.address().port);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  await renderSocialPreview();
  const files = ['screenshot-guide.png', 'screenshot-make-x.png', 'screenshot-options.png', 'social-preview.png'];
  for (const name of files) {
    const buffer = fs.readFileSync(path.join(outDir, name));
    console.log(`${name}: ${buffer.readUInt32BE(16)}x${buffer.readUInt32BE(20)}, ${(buffer.length / 1024).toFixed(1)} KB`);
  }
  console.log(`selected range: ${info.selected}`);
  console.log(`options page shows extension ID: ${info.optionsShowsExtensionId}`);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
