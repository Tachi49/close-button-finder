'use strict';
// Genuine MV3 extension in a disposable Chrome profile, on a local fixture only.
// No preview transport, extension API mocks, or internal content-script calls.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(process.env.KOKODA_TEST_ROOT || path.join(__dirname, '..'));
const baseline = process.env.KOKODA_EXPECT_BASELINE === '1';
const output = path.resolve(process.env.KOKODA_TEST_OUTPUT || path.join(root, 'screenshots', baseline ? 'review-real-baseline' : 'review-real-work'));
fs.mkdirSync(output, { recursive: true });
const fixture = `<!doctype html><html lang="ja"><meta charset="utf-8"><title>ここだ 回帰テスト</title><style>
body { margin:0; font:18px sans-serif; background:#e8eef3; min-height:1400px; }
h1 { margin:32px; font-size:24px; }
#modal {position:fixed;left:500px;top:300px;width:400px;height:250px;background:white;border:2px solid #aaa;box-sizing:border-box;padding:70px 35px;}
#native {position:absolute;right:10px;top:10px;width:32px;height:32px;padding:0;}
#failure {position:fixed;left:70px;top:250px;width:320px;height:200px;background:#fff;padding:35px;box-sizing:border-box;}
#keyboard-target {position:fixed;left:420px;top:250px;width:420px;height:260px;padding:40px;background:white;box-sizing:border-box;}
</style><h1>個人情報のないローカルテスト画面</h1><script>
window.nativeClicks=0;window.pageClicks=0;window.pageSubmits=0;
document.addEventListener('click',e=>{ if(e.target.closest('button,a'))window.pageClicks++; });
const scenario = location.pathname.slice(1);
if(scenario==='failure') {
 document.body.insertAdjacentHTML('beforeend','<div id="failure" aria-label="非表示失敗のテスト" style="display:block !important">非表示テスト</div>');
} else if(scenario==='keyboard') {
 document.body.insertAdjacentHTML('beforeend','<section id="keyboard-target" aria-label="テスト広告">キーボードで選べる広告</section>');
} else {
 document.documentElement.style.overflow='hidden';
 document.body.insertAdjacentHTML('beforeend','<section id="modal" role="dialog" aria-label="テストのお知らせ"><button id="native" aria-label="閉じる">×</button>テストのお知らせ</section>');
 document.querySelector('#native').addEventListener('click',()=>{window.nativeClicks++;document.documentElement.style.overflow='';document.querySelector('#modal').remove();});
}
</script></html>`;
const server = http.createServer((req, res) => {res.setHeader('Content-Type','text/html; charset=utf-8');res.end(fixture);});
const report = { root, baseline, transport: 'real MV3; CDP Extensions.loadUnpacked + Extensions.triggerAction', checks: [], errors: [] };
let context;
let profile;
(async () => {
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    profile = fs.mkdtempSync(path.join(output, 'test-profile-'));
    context = await chromium.launchPersistentContext(profile, {
      ...browserOptions(true),
      headless:true, ignoreDefaultArgs:['--disable-extensions'],
      args:['--enable-unsafe-extension-debugging','--disable-background-networking','--no-first-run'],
      viewport:{width:1280,height:900}, reducedMotion:'reduce'
    });
    const cdp = await context.browser().newBrowserCDPSession();
    report.browser = await cdp.send('Browser.getVersion');
    const loaded = await cdp.send('Extensions.loadUnpacked', {path:root});
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', {timeout:12000});
    report.runtime = await worker.evaluate(() => ({version:chrome.runtime.getManifest().version,id:chrome.runtime.id}));
    assert.equal(report.runtime.version, '1.0.1');
    const page = context.pages()[0];
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      return u.hostname === '127.0.0.1' || u.protocol === 'chrome-extension:' && u.hostname === loaded.id ? route.continue() : route.abort();
    });
    const ui = page.locator('kokoda-finder-ui');
    const generated = ui.locator('.generated-close');
    async function reset(scenario) {
      await page.goto(`http://127.0.0.1:${port}/${scenario}`);
      const targets = await cdp.send('Target.getTargets', {filter:[{type:'tab',exclude:false},{exclude:true}]});
      const tab = targets.targetInfos.find(t => t.url === page.url());
      assert.ok(tab);
      await cdp.send('Extensions.triggerAction', {id:loaded.id,targetId:tab.targetId});
      await ui.locator('.action-bar').waitFor({state:'visible'});
      assert.equal(await page.evaluate(() => typeof previewApply === 'undefined' && typeof previewMessage === 'undefined'), true);
    }
    async function createFor(selector) {
      await ui.locator('[data-action="create"]').click();
      const rect = await page.locator(selector).boundingBox();
      await page.mouse.click(rect.x+5,rect.y+5);
      await ui.locator('.picker-panel .primary').click();
      await generated.waitFor({state:'visible'});
    }
    async function tabTo(locator) {
      for (let n=0;n<30;n++) {
        if (await locator.evaluateAll(elements=>elements.some(el=>el.getRootNode().activeElement===el))) return;
        await page.keyboard.press('Tab');
      }
      assert.fail('Keyboard could not reach the requested extension control');
    }
    await reset('native');
    await createFor('#modal');
    const nativeRect = await page.locator('#native').boundingBox();
    report.nativeRect = nativeRect;
    report.generatedRect = await generated.boundingBox();
    if(!baseline) {
      const positions=[];
      for(let n=0;n<8;n++) {
        await page.waitForTimeout(70);
        const r=await generated.boundingBox();positions.push([r.x,r.y]);
      }
      assert.equal(new Set(positions.map(p=>JSON.stringify(p))).size,1,'stationary target must not move its generated control');
      report.checks.push({name:'stable-generated-position-through-tracking',positions,pass:true});
    }
    await page.screenshot({path:path.join(output,'native-close-before-click.png')});
    await page.mouse.click(nativeRect.x+nativeRect.width/2,nativeRect.y+nativeRect.height/2);
    const nativeOutcome = await page.evaluate(() => ({clicks:window.nativeClicks,scrollLock:document.documentElement.style.overflow,modalPresent:!!document.querySelector('#modal'),modalHidden:document.querySelector('#modal')?.hasAttribute('data-kokoda-cbf-hidden')||false}));
    if(baseline) {assert.equal(nativeOutcome.clicks,0);assert.equal(nativeOutcome.modalHidden,true);assert.equal(nativeOutcome.scrollLock,'hidden');}
    else {assert.equal(nativeOutcome.clicks,1);assert.equal(nativeOutcome.scrollLock,'');assert.equal(nativeOutcome.modalPresent,false);}
    report.checks.push({name:'native-close-hit-test-and-site-cleanup',outcome:nativeOutcome,pass:true});
    await reset('generated');
    await createFor('#modal');
    await generated.click();
    assert.equal(await page.locator('#modal').isVisible(),false);
    assert.equal(await page.evaluate(()=>window.nativeClicks),0);
    await ui.locator('[data-action="undo"]').click();
    assert.equal(await page.locator('#modal').isVisible(),true);
    report.checks.push({name:'generated-hide-and-undo-without-native-click',pass:true});
    await reset('failure');
    await createFor('#failure');
    await generated.click();
    const failure = await page.evaluate(() => {
      const shadow=document.querySelector('kokoda-finder-ui').shadowRoot;
      const status=shadow.querySelector('[role="status"]');
      const r=status.getBoundingClientRect(),css=getComputedStyle(status);
      return {visible:!!document.querySelector('#failure').getClientRects().length,ownedHidden:document.querySelector('#failure').hasAttribute('data-kokoda-cbf-hidden'),generated:shadow.querySelectorAll('.generated-close').length,undoDisabled:shadow.querySelector('[data-action="undo"]').disabled,statusText:status.textContent,statusRect:{width:r.width,height:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom},statusClip:css.clip};
    });
    assert.equal(failure.visible,true);assert.equal(failure.ownedHidden,false);assert.equal(failure.undoDisabled,true);
    if(baseline) {assert.equal(failure.generated,0);assert.ok(failure.statusRect.width<=1);}
    else {assert.equal(failure.generated,1);assert.ok(failure.statusRect.width>20&&failure.statusRect.height>10);assert.ok(failure.statusRect.left>=0&&failure.statusRect.right<=1280&&failure.statusRect.top>=0&&failure.statusRect.bottom<=900);assert.match(failure.statusText,/非表示|隠/);}
    await page.screenshot({path:path.join(output,'hide-failure.png')});
    report.checks.push({name:'hide-failure-visible-and-retryable',outcome:failure,pass:true});
    if(!baseline) {
      await page.locator('#failure').evaluate(el=>el.style.removeProperty('display'));
      await generated.click();
      assert.equal(await page.locator('#failure').isVisible(),false);
      await ui.locator('[data-action="undo"]').click();
      assert.equal(await page.locator('#failure').isVisible(),true);
      report.checks.push({name:'retry-after-site-style-change-and-undo',pass:true});
    }
    await reset('keyboard');
    await tabTo(ui.locator('[data-action="create"]'));
    await page.keyboard.press('Enter');
    if(baseline) {
      assert.equal(await ui.locator('.picker-panel .primary').count(),0);
      assert.equal(await ui.locator('.picker-panel button').count(),1);
      await page.keyboard.press('Escape');
      report.checks.push({name:'keyboard-initial-selection-missing-reproduced',pass:true});
    } else {
      // The accessible next-candidate control is operated by key events only.
      const next=ui.locator('[data-picker-direction="1"]');
      await tabTo(next);
      let selected=false;
      for(let i=0;i<12;i++) {
        await page.keyboard.press('Enter');
        if((await ui.locator('.picker-panel').innerText()).includes('テスト広告')) {selected=true;break;}
      }
      assert.equal(selected,true,'non-focusable target must be reachable without pointer');
      await tabTo(ui.locator('.picker-panel .primary'));
      await page.keyboard.press('Enter');
      assert.equal(await generated.evaluate(el=>el.getRootNode().activeElement===el),true);
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#keyboard-target').isVisible(),false);
      await tabTo(ui.locator('[data-action="undo"]'));
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#keyboard-target').isVisible(),true);
      assert.equal(await page.evaluate(()=>window.pageClicks),0);
      await page.screenshot({path:path.join(output,'keyboard-undo.png')});
      report.checks.push({name:'keyboard-only-initial-select-hide-undo-no-page-click',pass:true});
    }
    assert.deepEqual(report.errors,[]);
    report.status=baseline?'baseline-defects-reproduced':'passed';
  } catch(error) {report.status='failed';report.error=String(error.stack||error);process.exitCode=1;}
  finally {
    if(context)await context.close();
    await new Promise(resolve=>server.close(resolve));
    if(profile&&fs.existsSync(profile)) {
      const actual=fs.realpathSync(profile);
      assert.equal(path.dirname(actual),fs.realpathSync(output));
      assert.ok(path.basename(actual).startsWith('test-profile-'));
      fs.rmSync(actual,{recursive:true,force:true});
      report.profileRemoved=true;
    }
    fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report,null,2));
  }
})();
