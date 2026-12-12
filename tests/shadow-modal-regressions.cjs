'use strict';
// Genuine MV3 in an isolated headless profile. Fixture-owned references inspect
// closed roots; all extension controls and native close buttons use trusted input.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(process.env.KOKODA_EXTENSION_PATH || path.join(__dirname, '..'));
const output = path.resolve(process.env.KOKODA_TEST_OUTPUT || path.join(root, 'screenshots', 'shadow-modal'));
fs.mkdirSync(output, { recursive: true });
const fixture = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Local shadow modal regression</title>
<style>body{font:18px sans-serif}#range{position:fixed;left:180px;top:160px;width:520px;height:440px;background:#fee;padding:25px;box-sizing:border-box}#unrelated{position:fixed;left:800px;top:190px;width:260px;height:200px;background:#dfd;padding:20px;box-sizing:border-box}</style>
<button id="outside">Background action</button><section id="range" aria-label="Selected outer range">Selected outer range</section><section id="unrelated" aria-label="Unrelated range">Unrelated range</section>
<script>
window.shadowFixture = (() => {
  const roots = [], dialogs = new Map(), hosts = new Map();
  const nativeEvents = [], pageEvents = [];
  document.querySelector('#outside').onclick = e => pageEvents.push({ trusted:e.isTrusted });
  function host(id, parent=document.querySelector('#range')) {
    const element=document.createElement('div');element.id=id;element.style.cssText='display:block;width:1px;height:1px';parent.append(element);hosts.set(id,element);return element;
  }
  function build(id, modes, outer) {
    let parent=outer||host('host-'+id);
    for(let index=0;index<modes.length;index++){
      const root=parent.attachShadow({mode:modes[index]});roots.push(root);
      if(index+1<modes.length)parent=host('nested-'+id+'-'+index,root);else parent=root;
    }
    const dialog=document.createElement('dialog');dialog.id=id;
    dialog.style.cssText='position:fixed;left:0;top:0;width:560px;height:360px;padding:35px;margin:auto;box-sizing:border-box;background:white;color:black';
    const close=document.createElement('button');close.type='button';close.id='native-'+id;close.textContent='Close '+id;close.setAttribute('aria-label','Close '+id);close.style.cssText='position:absolute;right:15px;top:15px;width:110px;height:45px';
    close.onclick=e=>{nativeEvents.push({id,trusted:e.isTrusted});dialog.close();};
    const input=document.createElement('input');input.id='input-'+id;input.placeholder='Fixture input';
    const text=document.createElement('p');text.textContent='Fixture modal '+id;
    dialog.append(close,text,input);parent.append(dialog);dialogs.set(id,dialog);return dialog;
  }
  function uiHosts(){return [document,...roots].flatMap(root=>[...root.querySelectorAll('kokoda-finder-ui')]);}
  function ui(){return uiHosts()[0]||null;}
  function control(selector){return ui()?.shadowRoot?.querySelector(selector)||null;}
  function rect(element){if(!element)return null;const r=element.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};}
  function active(){let element=document.activeElement;for(let n=0;n<20&&element;n++){const root=element.shadowRoot||roots.find(root=>root.host===element);if(!root?.activeElement)break;element=root.activeElement;}return element;}
  function state(){const current=ui();return {status:control("[role=status]")?.textContent,generated:!!control(".generated-close"),hidden:document.querySelector('#range').getAttribute('data-kokoda-cbf-hidden'),unrelatedHidden:document.querySelector('#unrelated').getAttribute('data-kokoda-cbf-hidden'),uiCount:uiHosts().length,mount:current?.parentElement?.id||null,picker:!!control('.picker-panel'),undoDisabled:control('[data-action=undo]')?.disabled,dialogs:[...dialogs].map(([id,d])=>({id,modal:d.matches(':modal'),rect:rect(d),visible:d.getClientRects().length>0})),nativeEvents:[...nativeEvents],pageEvents:[...pageEvents]};}
  return {roots,dialogs,hosts,nativeEvents,pageEvents,host,build,ui,control,rect,active,state,
    open:id=>dialogs.get(id).showModal(), close:id=>dialogs.get(id).close(),
    controlRect:selector=>rect(control(selector)), nativeRect:id=>rect(dialogs.get(id).querySelector('button')),
    controlFocused:selector=>active()===control(selector),
    mountIs:id=>ui()?.parentElement===dialogs.get(id),
    countOwned:()=>[document,...roots].reduce((count,r)=>count+r.querySelectorAll('kokoda-finder-ui,kokoda-finder-overlay,kokoda-finder-chaos').length,0)};
})();
if(location.pathname==='/initial'){shadowFixture.build('initial',['closed','closed']);shadowFixture.open('initial');}
</script></html>`;
const server = http.createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(fixture);
});
const report = { transport: 'real MV3; localhost fixtures; closed roots inspected only via fixture-retained references; trusted mouse/keyboard controls',
  checks: [], errors: [], limitations: ['No claim of generic Shadow DOM close-button detection or picker traversal.', 'API-absence simulation omitted: real Chrome provides chrome.dom; no production-world API overrides or modified extension copies.'] };
let context;
(async () => {
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const profile = fs.mkdtempSync(path.join(output, 'test-profile-'));
    report.profile = profile;
    context = await chromium.launchPersistentContext(profile, {
      ...browserOptions(true),
      headless: true, ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging', '--disable-background-networking', '--no-first-run'],
      viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce'
    });
    const cdp = await context.browser().newBrowserCDPSession();
    report.browser = await cdp.send('Browser.getVersion');
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: root });
    report.extensionId = id;
    const page = context.pages()[0];
    const options = await context.newPage();
    for (const surface of [page, options]) {
      surface.setDefaultTimeout(5000);
      surface.on('pageerror', error => report.errors.push(error.message));
      await surface.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.hostname === '127.0.0.1' || url.protocol === 'chrome-extension:' && url.hostname === id ? route.continue() : route.abort();
      });
    }
    await options.goto('chrome-extension://' + id + '/options.html');
    await options.waitForFunction(() => !document.querySelector('#enabled').disabled);
    await options.locator('input[name=manualLevel][value="1"]').check();
    await options.waitForFunction(() => !document.querySelector('#enabled').disabled);
    async function reset(route = '/') {
      await options.bringToFront();
      if (await options.locator('#enabled').getAttribute('aria-checked') === 'false') {
        await options.locator('#enabled').click();
        await options.waitForFunction(() => !document.querySelector('#enabled').disabled);
      }
      while (await options.locator('#excludedHosts button').count()) {
        await options.locator('#excludedHosts button').first().click();
        await options.waitForFunction(() => !document.querySelector('#enabled').disabled);
      }
      await page.bringToFront();
      await page.goto('http://127.0.0.1:' + server.address().port + route);
      await triggerAction();
      await page.waitForFunction(() => shadowFixture.control('[data-action=create]'));
    }
    async function triggerAction() {
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }, { exclude: true }] });
      const target = targetInfos.find(target => target.url === page.url());
      assert.ok(target, 'fixture tab target exists');
      await cdp.send('Extensions.triggerAction', { id, targetId: target.targetId });
    }
    async function clickControl(selector) {
      await page.waitForFunction(selector => {
        const button = shadowFixture.control(selector), rect = shadowFixture.controlRect(selector);
        const surface=button?.closest('.action-bar,.picker-panel')||button;
        return button && !button.disabled && rect?.width > 0 && rect.height > 0 && getComputedStyle(button).visibility !== 'hidden' &&
          getComputedStyle(surface).position==='fixed' && getComputedStyle(button).pointerEvents==='auto';
      }, selector);
      await page.waitForFunction(selector => { const c=shadowFixture.control(selector), r=shadowFixture.controlRect(selector); if(!c || !r)return false; const key=JSON.stringify(r); window.auditRects ||= new WeakMap(); const same=auditRects.get(c)===key; auditRects.set(c,key); return same; }, selector);
      const rect = await page.evaluate(selector => shadowFixture.controlRect(selector), selector);
      assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 1200 && rect.y + rect.height <= 900, 'control inside viewport: ' + selector);
      await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
    }
    async function hide(selector) {
      await clickControl('[data-action=create]');
      await page.waitForFunction(() => shadowFixture.state().picker);
      const rect = await page.locator(selector).boundingBox(); assert.ok(rect);
      await page.mouse.click(rect.x + 12, rect.y + 12);
      await clickControl('.picker-panel .primary');
      await clickControl('.generated-close');
      await page.waitForFunction(selector => document.querySelector(selector).hasAttribute('data-kokoda-cbf-hidden'), selector);
      assert.equal(await page.locator(selector).isVisible(), false);
    }
    async function restored(ids, { ui = true } = {}) {
      await page.waitForFunction(() => !document.querySelector('#range').hasAttribute('data-kokoda-cbf-hidden'));
      const state = await page.evaluate(() => shadowFixture.state());
      for (const id of ids) {
        const modal = state.dialogs.find(dialog => dialog.id === id);
        assert.ok(modal?.modal && modal.visible && modal.rect.width > 0 && modal.rect.height > 0, id + ' remains a visible native modal');
      }
      assert.deepEqual(state.nativeEvents, [], 'extension must not click native close');
      if (!ui) assert.equal(state.uiCount, 0, 'safety restoration must not restart ended/excluded UI');
    }
    async function checkToolbar(id) {
      await page.waitForFunction(id => shadowFixture.mountIs(id), id);
      assert.equal(await page.evaluate(() => shadowFixture.state().uiCount), 1);
      // Shadow-internal picking is deliberately unsupported: Create must give
      // a visible explanation without installing a shield or picker trap.
      await clickControl('[data-action=create]');
      await page.waitForFunction(() => {
        const notice=shadowFixture.control('[role=status]'),rect=notice?.getBoundingClientRect();
        return !shadowFixture.state().picker && notice?.textContent && rect?.width>20 && rect.height>10;
      });
      assert.equal(await page.evaluate(() => !!shadowFixture.control('.selection-shield')), false);
      assert.equal(await page.evaluate(() => shadowFixture.controlFocused('[data-action=create]')), true);
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => shadowFixture.state().picker), false);
      assert.equal(await page.evaluate(id => shadowFixture.dialogs.get(id).matches(':modal'), id), true, 'Create fallback must preserve native modal');
    }
    async function closeNative(id) {
      const before = await page.evaluate(id => shadowFixture.nativeEvents.filter(event => event.id === id).length, id);
      const rect = await page.evaluate(id => shadowFixture.nativeRect(id), id);
      assert.ok(rect?.width > 0 && rect.height > 0);
      await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await page.waitForFunction(id => !shadowFixture.dialogs.get(id).matches(':modal'), id);
      const clicks = await page.evaluate(id => shadowFixture.nativeEvents.filter(event => event.id === id), id);
      assert.equal(clicks.length, before + 1); assert.ok(clicks.every(click => click.trusted === true));
    }
    async function test(name, callback, route) {
      try {
        await reset(route); await callback();
        report.checks.push({ name, pass: true, state: await page.evaluate(() => shadowFixture.state()) });
      } catch (error) {
        report.checks.push({ name, pass: false, error: String(error.stack || error), state: await page.evaluate(() => shadowFixture.state()).catch(() => null) });
        await page.screenshot({ path: path.join(output, name + '-failure.png') }).catch(() => {});
      }
    }
    for (const [name, modes] of [['open', ['open']], ['closed', ['closed']], ['open-closed', ['open', 'closed']], ['closed-open', ['closed', 'open']], ['closed-closed', ['closed', 'closed']]]) {
      await test('existing-' + name, async () => {
        await page.evaluate(modes => shadowFixture.build('later', modes), modes);
        await hide('#range'); await page.evaluate(() => shadowFixture.open('later'));
        await restored(['later']); await checkToolbar('later'); await closeNative('later');
      });
    }
    for (const [name, modes] of [['open', ['open']], ['closed', ['closed']], ['nested', ['closed', 'closed']]]) {
      await test('late-attach-no-parent-mutation-' + name, async () => {
        await page.evaluate(() => shadowFixture.host('late-host'));
        await hide('#range');
        const records = await page.evaluate(async modes => {
          const mutations = [];
          const observer = new MutationObserver(records => mutations.push(...records));
          observer.observe(document.querySelector('#range'), { subtree: true, childList: true });
          shadowFixture.build('later', modes, shadowFixture.hosts.get('late-host')); shadowFixture.open('later');
          await Promise.resolve(); mutations.push(...observer.takeRecords()); observer.disconnect(); return mutations.length;
        }, modes);
        assert.equal(records, 0, 'attachShadow and its internal changes have no ordinary ancestor mutation');
        await restored(['later']); await checkToolbar('later'); await closeNative('later');
      });
    }
    await test('root-inserted-after-range-hidden', async () => {
      await hide('#range');
      await page.evaluate(() => { shadowFixture.build('inserted', ['closed']); shadowFixture.open('inserted'); });
      await restored(['inserted']); await checkToolbar('inserted'); await closeNative('inserted');
    });
    await test('late-shadow-after-highlight-ended', async () => {
      await page.evaluate(() => shadowFixture.host('late-host')); await hide('#range');
      await clickControl('[data-action=end]'); await page.waitForFunction(() => shadowFixture.state().uiCount === 0);
      await page.evaluate(() => { shadowFixture.build('later', ['closed', 'closed'], shadowFixture.hosts.get('late-host')); shadowFixture.open('later'); });
      await restored(['later'], { ui: false }); await closeNative('later');
    });
    await test('late-shadow-after-site-excluded', async () => {
      await page.evaluate(() => shadowFixture.host('late-host')); await hide('#range');
      // Test configuration only: public Chrome storage API and a real worker
      // restart, followed by the toolbar action; no internal worker functions.
      await options.evaluate(() => chrome.storage.local.set({ excludedHosts: ['127.0.0.1'] }));
      const session = await context.newCDPSession(options);
      await session.send('ServiceWorker.enable'); await session.send('ServiceWorker.stopAllWorkers');
      await options.reload(); await options.waitForFunction(() => !document.querySelector('#enabled').disabled);
      assert.equal(await options.locator('#excludedHosts code').textContent(), '127.0.0.1');
      await page.bringToFront(); await triggerAction();
      await page.waitForFunction(() => shadowFixture.state().uiCount === 0);
      await page.evaluate(() => { shadowFixture.build('later', ['closed'], shadowFixture.hosts.get('late-host')); shadowFixture.open('later'); });
      await restored(['later'], { ui: false }); await closeNative('later');
    });
    await test('shadow-modal-stack-reverse-opening-order', async () => {
      await page.evaluate(() => { shadowFixture.build('first', ['closed']); shadowFixture.build('second', ['open', 'closed']); shadowFixture.open('second'); shadowFixture.open('first'); });
      await checkToolbar('first'); await closeNative('first');
      await checkToolbar('second'); await closeNative('second');
      await page.waitForFunction(() => shadowFixture.ui()?.parentElement === document.documentElement);
      await page.evaluate(() => { shadowFixture.open('first'); shadowFixture.open('second'); });
      await checkToolbar('second'); await closeNative('second');
      await checkToolbar('first'); await closeNative('first');
      assert.equal(await page.evaluate(() => shadowFixture.nativeEvents.length), 4);
    });
    await test('initial-nested-closed-modal-before-injection', async () => {
      await checkToolbar('initial'); await closeNative('initial');
    }, '/initial');
    await test('shadow-modal-interrupts-and-cancels-existing-picker', async () => {
      await page.evaluate(() => shadowFixture.build('later', ['closed']));
      await clickControl('[data-action=create]');
      await page.waitForFunction(() => shadowFixture.state().picker);
      await page.evaluate(() => shadowFixture.open('later'));
      await page.waitForFunction(() => !shadowFixture.state().picker && shadowFixture.mountIs('later'));
      assert.equal(await page.evaluate(() => !!shadowFixture.control('.selection-shield')), false);
      await checkToolbar('later'); await closeNative('later');
    });
    await test('already-open-shadow-modal-refuses-generated-ancestor-hide', async () => {
      await page.evaluate(() => shadowFixture.build('later', ['closed']));
      await clickControl('[data-action=create]');
      const rect = await page.locator('#range').boundingBox();
      await page.mouse.click(rect.x + 12, rect.y + 12);
      await clickControl('.picker-panel .primary');
      await page.evaluate(() => shadowFixture.open('later'));
      await page.waitForFunction(() => shadowFixture.mountIs('later'));
      await clickControl('.generated-close');
      assert.equal(await page.locator('#range').getAttribute('data-kokoda-cbf-hidden'), null);
      assert.equal(await page.evaluate(() => shadowFixture.dialogs.get('later').matches(':modal')), true);
      assert.equal(await page.evaluate(() => shadowFixture.control('[role=status]').classList.contains('ui-status-visible')), true);
      await closeNative('later');
    });
    await test('large-light-dom-offcenter-modal-without-focus-or-backdrop-hit', async () => {
      await page.evaluate(() => {
        const fragment=document.createDocumentFragment();
        for(let i=0;i<11000;i++)fragment.append(document.createElement('i'));
        document.body.prepend(fragment);
        const style=document.createElement('style');style.textContent='dialog::backdrop{pointer-events:none}';document.head.append(style);
        const dialog=document.createElement('dialog');dialog.id='large-light';
        dialog.style.cssText='position:fixed;left:80px;top:100px;margin:0;width:240px;height:150px';
        const close=document.createElement('button');close.type='button';close.textContent='Native Close';
        close.onclick=e=>{shadowFixture.nativeEvents.push({id:'large-light',trusted:e.isTrusted});dialog.close();};dialog.append(close);
        document.body.append(dialog);shadowFixture.dialogs.set('large-light',dialog);dialog.showModal();close.blur();dialog.blur();
      });
      await page.waitForFunction(() => shadowFixture.mountIs('large-light'));
      await clickControl('[data-action=create]');
      await page.waitForFunction(() => shadowFixture.state().picker);
      await page.keyboard.press('Escape');
      await closeNative('large-light');
    });
    await test('late-shadow-without-hidden-range-interrupts-picker', async () => {
      await page.evaluate(() => shadowFixture.host('late-visible'));
      await clickControl('[data-action=create]');
      await page.waitForFunction(() => shadowFixture.state().picker);
      await page.evaluate(() => {
        shadowFixture.build('later',['closed'],shadowFixture.hosts.get('late-visible'));
        shadowFixture.open('later');
      });
      await page.waitForFunction(() => !shadowFixture.state().picker && shadowFixture.mountIs('later'));
      assert.equal(await page.evaluate(() => !!shadowFixture.control('.selection-shield')),false);
      await checkToolbar('later');await closeNative('later');
    });
    await test('generated-control-keeps-focus-through-shadow-tracking', async () => {
      await page.evaluate(() => shadowFixture.build('later', ['closed']));
      await clickControl('[data-action=create]');
      const rect=await page.locator('#range').boundingBox();await page.mouse.click(rect.x+12,rect.y+12);
      await clickControl('.picker-panel .primary');
      assert.equal(await page.evaluate(() => shadowFixture.controlFocused('.generated-close')),true);
      for(let i=0;i<8;i++){
        await page.waitForTimeout(80);
        assert.equal(await page.evaluate(() => shadowFixture.controlFocused('.generated-close')),true);
      }
      await page.evaluate(() => shadowFixture.open('later'));
      await page.waitForFunction(() => shadowFixture.mountIs('later'));
      await checkToolbar('later');
      for(let i=0;i<8;i++){
        await page.waitForTimeout(80);
        assert.equal(await page.evaluate(() => shadowFixture.controlFocused('[data-action=create]')),true);
      }
      await closeNative('later');
    });
    await test('ending-highlight-inside-closed-modal-keeps-native-close-usable', async () => {
      await page.evaluate(() => { shadowFixture.build('later', ['closed']); shadowFixture.open('later'); });
      await checkToolbar('later'); await clickControl('[data-action=end]');
      await page.waitForFunction(() => shadowFixture.state().uiCount === 0);
      await closeNative('later');
    });
    await test('owned-token-restored-unrelated-undo-retained', async () => {
      await page.evaluate(() => shadowFixture.build('later', ['closed']));
      await hide('#unrelated'); await hide('#range');
      await page.evaluate(() => shadowFixture.open('later')); await restored(['later']);
      assert.equal(await page.locator('#unrelated').isVisible(), false);
      await checkToolbar('later');
      await clickControl('[data-action=undo]');
      assert.equal(await page.locator('#unrelated').getAttribute('data-kokoda-cbf-hidden'), null);
      assert.equal(await page.locator('#unrelated').isVisible(), true);
      assert.equal(await page.evaluate(() => shadowFixture.state().undoDisabled), true);
      assert.equal(await page.evaluate(() => shadowFixture.dialogs.get('later').matches(':modal')), true);
      await closeNative('later');
    });
    await test('foreign-hidden-token-is-not-removed', async () => {
      await page.evaluate(() => shadowFixture.build('later', ['closed'])); await hide('#range');
      await page.evaluate(() => { document.querySelector('#range').setAttribute('data-kokoda-cbf-hidden', 'fixture-foreign-token'); shadowFixture.open('later'); });
      await page.waitForTimeout(700);
      assert.equal(await page.locator('#range').getAttribute('data-kokoda-cbf-hidden'), 'fixture-foreign-token');
      // Fixture cleanup only: it owns this foreign token.
      await page.evaluate(() => document.querySelector('#range').removeAttribute('data-kokoda-cbf-hidden'));
      await closeNative('later');
    });
    await test('nonmodal-shadow-dialog-stays-hidden-until-undo', async () => {
      await page.evaluate(() => shadowFixture.build('nonmodal', ['closed'])); await hide('#range');
      await page.evaluate(() => shadowFixture.dialogs.get('nonmodal').show());
      await page.waitForTimeout(700);
      assert.notEqual(await page.locator('#range').getAttribute('data-kokoda-cbf-hidden'), null);
      assert.equal(await page.evaluate(() => shadowFixture.dialogs.get('nonmodal').matches(':modal')), false);
      assert.equal(await page.evaluate(() => shadowFixture.ui()?.parentElement === document.documentElement), true);
      await clickControl('[data-action=undo]');
      assert.equal(await page.locator('#range').getAttribute('data-kokoda-cbf-hidden'), null);
      assert.equal(await page.evaluate(() => shadowFixture.dialogs.get('nonmodal').getClientRects().length > 0), true);
      await closeNative('nonmodal');
    });
    await test('global-off-restores-hidden-ranges-and-cleans-shadow-ui', async () => {
      await page.evaluate(() => shadowFixture.build('later', ['closed']));
      await hide('#unrelated'); await hide('#range');
      await page.evaluate(() => shadowFixture.open('later')); await restored(['later']); await checkToolbar('later');
      await options.bringToFront(); await options.locator('#enabled').click();
      await options.waitForFunction(() => !document.querySelector('#enabled').disabled && document.querySelector('#enabled').getAttribute('aria-checked') === 'false');
      await page.bringToFront();
      await page.waitForFunction(() => shadowFixture.countOwned() === 0 && !document.querySelector('#unrelated').hasAttribute('data-kokoda-cbf-hidden'));
      assert.equal(await page.locator('#range').getAttribute('data-kokoda-cbf-hidden'), null);
      assert.equal(await page.locator('#unrelated').isVisible(), true);
      await closeNative('later');
    });
    report.status = report.checks.every(check => check.pass) && !report.errors.length ? 'passed' : 'failed';
    if (report.status === 'failed') process.exitCode = 1;
  } catch (error) { report.status = 'failed'; report.error = String(error.stack || error); process.exitCode = 1; }
  finally {
    if (context) await context.close();
    await new Promise(resolve => server.close(resolve));
    // Keep this isolated profile as evidence; never touch an owner's profile.
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  }
})();
