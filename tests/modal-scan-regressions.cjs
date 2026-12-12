'use strict';
// Real MV3 in an isolated headless profile. Counts full-document modal walks by
// wrapping chrome.dom.openOrClosedShadowRoot inside the extension's isolated world
// (test-only instrumentation; the shipped code is unchanged) and checks that
// text-only page churn does not trigger per-mutation walks, while Shadow-DOM
// modals still narrow candidates, move the toolbar and restore hidden ranges.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(process.env.KOKODA_EXTENSION_PATH || path.join(__dirname, '..'));
const output = path.resolve(process.env.KOKODA_TEST_OUTPUT || path.join(root, 'screenshots', 'modal-scan'));
fs.mkdirSync(output, { recursive: true });

const fixture = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Modal scan regression</title>
<style>body{font:16px sans-serif;margin:0}#range{position:fixed;left:40px;top:300px;width:420px;height:260px;background:#fee}
.modal{position:fixed;width:260px;height:160px;background:#eef;padding:8px;box-sizing:border-box}
.modal button{position:absolute;right:6px;top:6px;width:40px;height:40px}</style>
<section id="range" aria-label="Selected range">Selected range</section><span id="ticker">0</span><p id="char">x</p><div id="bulk"></div>
<script>
const bulk=document.querySelector('#bulk');for(let i=0;i<1500;i++){const d=document.createElement('div');d.textContent='row '+i;bulk.append(d);}
window.fx=(()=>{
  const roots=[],dialogs=new Map();let timer=0,n=0;
  function churn(){clearInterval(timer);timer=setInterval(()=>{n++;document.querySelector('#ticker').textContent=String(n);document.querySelector('#char').firstChild.data='x'+n;},20);}
  function candidate(id,left,top,parent=document.body){const box=document.createElement('div');box.className='modal';box.id=id;box.style.left=left+'px';box.style.top=top+'px';
    const b=document.createElement('button');b.type='button';b.setAttribute('aria-label','Close '+id);b.textContent='×';box.append(b);parent.append(box);return box;}
  function shadowModal(id,mode,parent=document.body,slotted=false){const host=document.createElement('div');host.id='host-'+id;if(slotted)host.className='modal-host';parent.append(host);
    const r=host.attachShadow({mode});roots.push(r);const d=document.createElement('dialog');d.style.cssText='width:420px;height:240px;padding:20px';
    const t=document.createElement('p');t.textContent='Shadow modal '+id;d.append(t);if(slotted)d.append(document.createElement('slot'));r.append(d);dialogs.set(id,d);return host;}
  function uiHosts(){return [document,...roots,...[...dialogs.values()]].flatMap(r=>[...r.querySelectorAll('kokoda-finder-ui')]);}
  function control(sel){return uiHosts()[0]?.shadowRoot?.querySelector(sel)||null;}
  function beacons(){return document.querySelector('kokoda-finder-overlay')?.shadowRoot?.querySelectorAll('.beacon').length||0;}
  return {churn,candidate,shadowModal,dialogs,control,beacons,uiHosts,open:id=>dialogs.get(id).showModal(),close:id=>dialogs.get(id).close(),
    uiIn:id=>uiHosts()[0]?.parentElement===dialogs.get(id)};
})();
</script></html>`;

const report = { transport: 'real MV3; localhost fixture; walk count = calls of chrome.dom.openOrClosedShadowRoot(document.documentElement) in the isolated world', checks: [], errors: [] };
const server = http.createServer((request, response) => { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(fixture); });
let context;
(async () => {
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const profile = fs.mkdtempSync(path.join(output, 'test-profile-'));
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
      globalThis.__auditWalks = 0;
      dom.openOrClosedShadowRoot = element => { if (element === document.documentElement) globalThis.__auditWalks++; return original(element); };
      return dom.openOrClosedShadowRoot !== original;
    })()`);
    const walks = () => isolated('globalThis.__auditWalks');
    async function load() {
      await page.bringToFront();
      await page.goto('http://127.0.0.1:' + server.address().port + '/');
      assert.equal(await instrument(), true, 'walk counter installed');
      await page.waitForTimeout(600);
    }
    async function windowCount(ms) {
      const before = await walks();
      await page.waitForTimeout(ms);
      return (await walks()) - before;
    }
    async function triggerAction() {
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }, { exclude: true }] });
      const target = targetInfos.find(t => t.url === page.url());
      await cdp.send('Extensions.triggerAction', { id, targetId: target.targetId });
    }
    async function clickControl(selector) {
      await page.waitForFunction(selector => { const c = fx.control(selector); const r = c?.getBoundingClientRect(); return c && !c.disabled && r.width > 0 && r.height > 0; }, selector);
      await page.waitForTimeout(150);
      const r = await page.evaluate(selector => { const b = fx.control(selector).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; }, selector);
      await page.mouse.click(r.x + r.w / 2, r.y + r.h / 2);
    }
    async function check(name, callback) {
      try { await load(); const detail = await callback(); report.checks.push({ name, pass: true, ...detail }); }
      catch (error) {
        const diag = await page.evaluate(() => ({ visibility: document.visibilityState, focus: document.hasFocus(), beacons: fx.beacons(), overlay: !!document.querySelector('kokoda-finder-overlay'), ui: fx.uiHosts().length })).catch(() => null);
        report.checks.push({ name, pass: false, error: String(error.stack || error), diag, walks: await walks().catch(() => null) });
        await page.screenshot({ path: path.join(output, name + '-failure.png') }).catch(() => {});
      }
    }

    await check('normal-no-candidate-text-churn-no-walks', async () => {
      await page.evaluate(() => fx.churn());
      const count = await windowCount(2500);
      assert.equal(count, 0, 'no full modal walk without a candidate');
      assert.equal(await page.evaluate(() => fx.beacons()), 0);
      return { walks: count, windowMs: 2500 };
    });

    await check('normal-candidate-text-churn-walks-at-poll-cadence', async () => {
      await page.evaluate(() => fx.candidate('ad', 700, 40));
      await page.waitForFunction(() => fx.beacons() === 1);
      await page.evaluate(() => fx.churn());
      const count = await windowCount(3000);
      // 250ms snapshot reuse at a 10/s detection rate: about 10-12 walks in 3s.
      // Per-mutation invalidation would walk on every detection pass (about 30).
      assert.ok(count >= 1 && count <= 18, 'walks follow the 250ms cadence, not each text mutation: ' + count);
      assert.equal(await page.evaluate(() => fx.beacons()), 1, 'candidate display unchanged');
      return { walks: count, windowMs: 3000 };
    });

    await check('normal-late-candidate-narrowed-to-shadow-modal', async () => {
      await page.evaluate(() => { fx.churn(); const host = fx.shadowModal('m', 'open', document.body, true); fx.open('m'); window.slotHost = host; });
      await page.waitForTimeout(400);
      await page.evaluate(() => fx.candidate('outside', 700, 40));
      await page.waitForTimeout(800);
      assert.equal(await page.evaluate(() => fx.beacons()), 0, 'candidate outside the shadow modal is not shown');
      await page.evaluate(() => { const box = fx.candidate('inside', 0, 0, slotHost); box.style.position = 'relative'; slotHost.classList.add('modal'); });
      await page.waitForFunction(() => fx.beacons() === 1);
      await page.evaluate(() => fx.close('m'));
      await page.waitForFunction(() => fx.beacons() === 1 && document.querySelector('#outside'));
      return {};
    });

    await check('highlight-late-shadow-modal-moves-toolbar-and-restores', async () => {
      await page.evaluate(() => fx.churn());
      await triggerAction();
      await page.waitForFunction(() => fx.control('[data-action=create]'));
      const count = await windowCount(3000);
      assert.ok(count <= 18, 'highlight mode with text churn does not walk per mutation: ' + count);
      await page.evaluate(() => { fx.shadowModal('a', 'closed'); fx.open('a'); });
      await page.waitForFunction(() => fx.uiIn('a'), null, { timeout: 3000 });
      await page.evaluate(() => fx.close('a'));
      await page.waitForFunction(() => !fx.uiIn('a'), null, { timeout: 3000 });
      await clickControl('[data-action=create]');
      await page.waitForFunction(() => fx.control('.picker-panel'));
      const box = await page.locator('#range').boundingBox();
      await page.mouse.click(box.x + 12, box.y + 12);
      await clickControl('.picker-panel .primary');
      await clickControl('.generated-close');
      await page.waitForFunction(() => document.querySelector('#range').hasAttribute('data-kokoda-cbf-hidden'));
      await page.evaluate(() => { fx.shadowModal('b', 'closed', document.querySelector('#range')); fx.open('b'); });
      await page.waitForFunction(() => !document.querySelector('#range').hasAttribute('data-kokoda-cbf-hidden'), null, { timeout: 3000 });
      await page.waitForFunction(() => fx.uiIn('b'), null, { timeout: 3000 });
      return { highlightWalks: count, windowMs: 3000 };
    });

    report.status = report.checks.length === 4 && report.checks.every(c => c.pass) && !report.errors.length ? 'passed' : 'failed';
  } catch (error) {
    report.status = 'failed'; report.errors.push(String(error.stack || error));
  } finally {
    await context?.close().catch(() => {});
    server.close();
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'passed') process.exitCode = 1;
  }
})();
