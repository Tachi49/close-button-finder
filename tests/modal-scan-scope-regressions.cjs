'use strict';
// Real MV3 in an isolated headless profile. The composed-tree modal scan asks
// chrome.dom.openOrClosedShadowRoot() only about elements that can host an author shadow root
// (custom elements and the 18 HTML names of the DOM "valid shadow host name" list) plus the scan
// root. Counts the calls per tag name in the extension's isolated world (test-only wrapper; the
// shipped code is unchanged) and checks that closed shadow-root modals hosted in a custom element
// and in a <div> are still found, while <li>/<button> (which cannot host one) are skipped.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(process.env.KOKODA_EXTENSION_PATH || path.join(__dirname, '..'));
const output = path.resolve(process.env.KOKODA_TEST_OUTPUT || path.join(root, 'screenshots', 'modal-scan-scope'));
fs.mkdirSync(output, { recursive: true });

const fixture = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Modal scan scope</title>
<style>body{font:16px sans-serif;margin:0}.modal{position:fixed;width:260px;height:160px;background:#eef;padding:8px;box-sizing:border-box}
.modal button{position:absolute;right:6px;top:6px;width:40px;height:40px}li{display:inline-block;width:40px}</style>
<ul id="list"></ul><div id="buttons"></div>
<p>UA shadow roots: <input id="ua-input"> <textarea id="ua-textarea"></textarea> <select id="ua-select"><option>a</option></select>
<details id="ua-details"><summary>s</summary>d</details> <video id="ua-video" width="20" height="20"></video> <meter id="ua-meter" value="1"></meter></p>
<script>
const list=document.querySelector('#list'),buttons=document.querySelector('#buttons');
for(let i=0;i<300;i++){const li=document.createElement('li');li.textContent='item '+i;list.append(li);}
for(let i=0;i<200;i++){const b=document.createElement('button');b.type='button';b.textContent='Action '+i;buttons.append(b);}
customElements.define('promo-host', class extends HTMLElement {});
window.fx=(()=>{
  const dialogs=new Map();
  function candidate(id,left,top){const box=document.createElement('div');box.className='modal';box.id=id;box.style.left=left+'px';box.style.top=top+'px';box.setAttribute('role','dialog');
    const b=document.createElement('button');b.type='button';b.setAttribute('aria-label','Close '+id);b.textContent='×';box.append(b);document.body.append(box);return box;}
  function closedModal(id,tag){const host=document.createElement(tag);host.id='host-'+id;document.body.append(host);
    const r=host.attachShadow({mode:'closed'});const d=document.createElement('dialog');d.style.cssText='width:420px;height:240px;padding:20px';
    const t=document.createElement('p');t.textContent='Closed shadow modal '+id;d.append(t);r.append(d);dialogs.set(id,d);return host;}
  function uiHosts(){return [document,...[...dialogs.values()]].flatMap(r=>[...r.querySelectorAll('kokoda-finder-ui')]);}
  function beacons(){return document.querySelector('kokoda-finder-overlay')?.shadowRoot?.querySelectorAll('.beacon').length||0;}
  return {candidate,closedModal,dialogs,beacons,open:id=>dialogs.get(id).showModal(),close:id=>dialogs.get(id).close(),
    uiIn:id=>uiHosts().some(host=>host.parentElement===dialogs.get(id))};
})();
</script></html>`;

const report = { transport: 'real MV3; localhost fixture; calls of chrome.dom.openOrClosedShadowRoot counted per tag name in the isolated world', checks: [], errors: [] };
const server = http.createServer((request, response) => { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(fixture); });
let context, profile;
(async () => {
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    profile = fs.mkdtempSync(path.join(output, 'test-profile-'));
    context = await chromium.launchPersistentContext(profile, {
      ...browserOptions(true), headless: true, ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging', '--disable-background-networking', '--no-first-run'],
      viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce'
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: root });
    const page = context.pages()[0];
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => report.errors.push(error.message));
    const options = await context.newPage();
    await options.goto('chrome-extension://' + id + '/options.html');
    await options.waitForFunction(() => !document.querySelector('#enabled').disabled);
    await options.locator('input[name=manualLevel][value="1"]').check();
    await options.waitForFunction(() => !document.querySelector('#enabled').disabled);
    await options.close();

    const session = await context.newCDPSession(page);
    const worlds = new Map();
    session.on('Runtime.executionContextCreated', ({ context: c }) => worlds.set(c.id, c));
    session.on('Runtime.executionContextsCleared', () => worlds.clear());
    await session.send('Runtime.enable');
    const { frameTree } = await session.send('Page.getFrameTree');
    const mainFrame = frameTree.frame.id;
    async function isolated(expression) {
      for (let attempt = 0; attempt < 50; attempt++) {
        for (const world of worlds.values()) {
          if (world.auxData?.isDefault || world.auxData?.frameId !== mainFrame) continue;
          const probe = await session.send('Runtime.evaluate', { contextId: world.id, expression: 'globalThis.chrome?.runtime?.id', returnByValue: true }).catch(() => null);
          if (probe?.result?.value !== id) continue;
          const result = await session.send('Runtime.evaluate', { contextId: world.id, expression, returnByValue: true });
          return result.result.value;
        }
        await page.waitForTimeout(100);
      }
      throw new Error('extension isolated world not found');
    }
    const instrument = () => isolated(`(() => {
      const dom = chrome.dom, original = dom.openOrClosedShadowRoot.bind(dom);
      globalThis.__scopeCalls = {};
      dom.openOrClosedShadowRoot = element => { const tag = element?.localName || '?'; globalThis.__scopeCalls[tag] = (globalThis.__scopeCalls[tag] || 0) + 1; return original(element); };
      return dom.openOrClosedShadowRoot !== original;
    })()`);
    const calls = () => isolated('({ ...globalThis.__scopeCalls })');
    const resetCalls = () => isolated('globalThis.__scopeCalls = {}, true');
    async function load() {
      await page.bringToFront();
      await page.goto('http://127.0.0.1:' + server.address().port + '/');
      assert.equal(await instrument(), true, 'call counter installed');
      await page.waitForTimeout(400);
    }
    async function triggerAction() {
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }, { exclude: true }] });
      const target = targetInfos.find(t => t.url === page.url());
      await cdp.send('Extensions.triggerAction', { id, targetId: target.targetId });
    }
    async function check(name, callback) {
      try { await load(); const detail = await callback(); report.checks.push({ name, pass: true, ...detail }); }
      catch (error) {
        report.checks.push({ name, pass: false, error: String(error.stack || error), calls: await calls().catch(() => null) });
        await page.screenshot({ path: path.join(output, name + '-failure.png') }).catch(() => {});
      }
    }

    await check('ua-shadow-roots-are-not-exposed', async () => {
      // The skipped elements can only have user-agent shadow roots, which the API does not return.
      const exposed = await isolated(`['ua-input','ua-textarea','ua-select','ua-details','ua-video','ua-meter','list']
        .map(id => document.getElementById(id)).filter(element => chrome.dom.openOrClosedShadowRoot(element) !== null).map(element => element.id)`);
      assert.deepEqual(exposed, []);
      return { exposed };
    });

    await check('normal-scan-skips-non-hosts-and-finds-closed-modals', async () => {
      await page.evaluate(() => { fx.closedModal('custom', 'promo-host'); fx.closedModal('plain', 'div'); });
      await page.evaluate(() => fx.candidate('outside', 700, 40));
      await page.waitForFunction(() => fx.beacons() === 1);
      await resetCalls();
      await page.waitForTimeout(1500);
      const counted = await calls();
      assert.ok((counted.html || 0) >= 1, 'full-document scans ran (the scan root is always asked)');
      assert.equal(counted.li || 0, 0, '<li> cannot host a shadow root');
      assert.equal(counted.button || 0, 0, '<button> cannot host a shadow root');
      for (const tag of ['ul', 'input', 'textarea', 'select', 'details', 'video', 'meter', 'option', 'summary', 'head', 'script', 'style', 'meta', 'title', 'dialog']) {
        assert.equal(counted[tag] || 0, 0, `<${tag}> is skipped`);
      }
      assert.ok((counted['promo-host'] || 0) >= 1, 'custom element host is asked');
      assert.ok((counted.div || 0) >= 1 && (counted.p || 0) >= 1, 'div and p are asked');
      // A closed-root modal in the custom element narrows the candidates; then the one in the div.
      for (const modal of ['custom', 'plain']) {
        await page.evaluate(modal => fx.open(modal), modal);
        await page.waitForFunction(() => fx.beacons() === 0, null, { timeout: 3000 });
        await page.evaluate(modal => fx.close(modal), modal);
        await page.waitForFunction(() => fx.beacons() === 1, null, { timeout: 3000 });
      }
      return { calls: counted };
    });

    await check('highlight-toolbar-moves-into-closed-modals', async () => {
      await page.evaluate(() => { fx.closedModal('custom', 'promo-host'); fx.closedModal('plain', 'div'); fx.candidate('outside', 700, 40); });
      await triggerAction();
      await page.waitForFunction(() => document.querySelector('kokoda-finder-ui'));
      for (const modal of ['custom', 'plain']) {
        await page.evaluate(modal => fx.open(modal), modal);
        await page.waitForFunction(modal => fx.uiIn(modal), modal, { timeout: 3000 });
        await page.evaluate(modal => fx.close(modal), modal);
        await page.waitForFunction(modal => !fx.uiIn(modal), modal, { timeout: 3000 });
      }
      const counted = await calls();
      assert.equal(counted.li || 0, 0);
      return { calls: counted };
    });

    report.status = report.checks.length === 3 && report.checks.every(c => c.pass) && !report.errors.length ? 'passed' : 'failed';
  } catch (error) {
    report.status = 'failed'; report.errors.push(String(error.stack || error));
  } finally {
    await context?.close().catch(() => {});
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
    server.close();
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'passed') process.exitCode = 1;
  }
})();
