const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const root = path.resolve(process.env.KOKODA_REVIEW_ROOT || path.join(__dirname, '..'));
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.KOKODA_BROWSER_PATH, headless: true });
  const failures = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    async function setup(conflict = false, packed = false) {
      await page.goto(pathToFileURL(path.join(root, 'tests/preview.html')).href);
      await page.waitForFunction(() => typeof previewApply === 'function');
      await page.evaluate(({conflict,packed}) => {
        previewApply('highlight', {manualLevel:1});
        window.nativeCount = 0;
        const modal = document.createElement('section'); modal.id='reg-modal';
        modal.style.cssText='position:fixed;left:500px;top:300px;width:400px;height:250px;background:white;z-index:9999';
        if(conflict) modal.style.setProperty('display','inline-block','important');
        modal.innerHTML='<button id="reg-native" aria-label="Close" style="position:absolute;right:8px;top:8px;width:32px;height:32px">×</button>';
        modal.firstChild.onclick=()=>{window.nativeCount++;document.documentElement.style.overflow='';modal.remove()};
        document.documentElement.style.overflow='hidden'; document.body.append(modal);
        if(packed){const cover=document.createElement('button');cover.id='reg-cover';cover.style.cssText='position:fixed;inset:0;width:100vw;height:100vh;z-index:9998';document.body.append(cover)}
      },{conflict,packed});
      await page.locator('kokoda-finder-ui [data-action=create]').click();
      await page.mouse.click(520,430);
      await page.locator('kokoda-finder-ui .picker-panel .primary').click();
    }
    async function test(name,fn){try{await fn();console.log('PASS '+name)}catch(e){failures.push(name+': '+e.message);console.log('FAIL '+name+': '+e.message)}}
    await test('failure visible, retryable and reversible', async()=>{
      await setup(true);
      await page.locator('kokoda-finder-ui .generated-close').click();
      const status=page.locator('kokoda-finder-ui .ui-status');
      assert.match(await status.innerText(),/隠せません/);
      assert.ok(await status.evaluate(el=>el.getBoundingClientRect().width>10 && getComputedStyle(el).clipPath==='none'));
      assert.equal(await status.getAttribute('aria-live'),'polite');
      assert.equal(await page.locator('#reg-modal').getAttribute('data-kokoda-cbf-hidden'),null);
      assert.equal(await page.locator('kokoda-finder-ui [data-action=undo]').isDisabled(),true);
      assert.equal(await page.locator('kokoda-finder-ui .generated-close').count(),1);
      await page.locator('#reg-modal').evaluate(el=>el.style.removeProperty('display'));
      await page.locator('kokoda-finder-ui .generated-close').click();
      assert.equal(await page.locator('#reg-modal').isVisible(),false);
      await page.locator('kokoda-finder-ui [data-action=undo]').click();
      assert.equal(await page.locator('#reg-modal').isVisible(),true);
      assert.equal(await page.evaluate(()=>nativeCount),0);
    });
    await test('native close receives original input after generated close creation',async()=>{
      await setup();
      const box=await page.locator('#reg-native').boundingBox();
      await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
      assert.equal(await page.evaluate(()=>nativeCount),1);
      assert.equal(await page.evaluate(()=>document.documentElement.style.overflow),'');
    });
    await test('crowded placement falls back to labelled toolbar action',async()=>{
      await setup(false,true);
      // Every candidate hit area is occupied by an interactive surface.
      await page.locator('#reg-modal').evaluate(el=>el.setAttribute('role','button'));
      await page.mouse.move(20,20);
      const fallback=page.locator('kokoda-finder-ui .action-bar .generated-close');
      await fallback.waitFor({timeout:3000});
      assert.match(await fallback.innerText(),/隠す/);
      assert.match(await fallback.getAttribute('aria-label'),/範囲\d+: section/);
      await fallback.focus();
      await page.waitForTimeout(400);
      assert.equal(await fallback.evaluate(el=>el.getRootNode().activeElement===el),true);
      await page.keyboard.press('End');
      assert.equal(await fallback.evaluate(el=>el.getRootNode().activeElement===el),true);
      await fallback.click();
      assert.equal(await page.locator('#reg-modal').isVisible(),false);
      await page.locator('kokoda-finder-ui [data-action=undo]').click();
      assert.equal(await page.locator('#reg-modal').isVisible(),true);
    });
    await test('edge placement tracks resize without covering native close',async()=>{
      await setup();
      await page.locator('#reg-modal').evaluate(el=>{el.style.left='auto';el.style.right='0';el.style.top='0'});
      await page.setViewportSize({width:1000,height:800});
      await page.mouse.move(25,25);
      await page.waitForTimeout(120);
      const generated=await page.locator('kokoda-finder-ui .generated-close').boundingBox();
      assert.ok(generated.x>=0 && generated.y>=0 && generated.x+generated.width<=1000);
      const native=await page.locator('#reg-native').boundingBox();
      await page.mouse.click(native.x+native.width/2,native.y+native.height/2);
      assert.equal(await page.evaluate(()=>nativeCount),1);
      await page.setViewportSize({width:1280,height:900});
    });
    await test('removed target clears orphan control without an Undo record',async()=>{
      await setup();
      await page.locator('#reg-modal').evaluate(el=>el.remove());
      await page.waitForFunction(()=>!document.querySelector('kokoda-finder-ui')?.shadowRoot.querySelector('.generated-close'));
      assert.equal(await page.locator('kokoda-finder-ui [data-action=undo]').isDisabled(),true);
    });
    await test('tracking retains generated focus and reports bounded hit-test cost',async()=>{
      await setup();
      await page.locator('kokoda-finder-ui .generated-close').focus();
      await page.evaluate(()=>{const original=document.elementFromPoint.bind(document);window.hitMetrics={calls:0,ms:0};document.elementFromPoint=(...args)=>{const start=performance.now();const result=original(...args);hitMetrics.calls++;hitMetrics.ms+=performance.now()-start;return result}});
      await page.waitForTimeout(700);
      console.log('METRICS '+JSON.stringify(await page.evaluate(()=>hitMetrics)));
      assert.equal(await page.locator('kokoda-finder-ui .generated-close').evaluate(el=>el.getRootNode().activeElement===el),true);
      await page.keyboard.press('Tab');
      await page.waitForTimeout(200);
      assert.equal(await page.locator('kokoda-finder-ui .generated-close').evaluate(el=>el.getRootNode().activeElement===el),false);
    });
    await test('five controls keep focus through bounded tracking',async()=>{
      await setup();
      for(let i=1;i<5;i++){
        await page.locator('kokoda-finder-ui [data-action=create]').click();
        await page.mouse.click(520,430);
        await page.locator('kokoda-finder-ui .picker-panel .primary').click();
      }
      assert.equal(await page.locator('kokoda-finder-ui .generated-close').count(),5);
      await page.evaluate(()=>{const original=document.elementFromPoint.bind(document);window.hitMetrics={calls:0,ms:0};document.elementFromPoint=(...args)=>{const start=performance.now();const result=original(...args);hitMetrics.calls++;hitMetrics.ms+=performance.now()-start;return result}});
      await page.waitForTimeout(700);
      console.log('FIVE_CONTROL_METRICS '+JSON.stringify(await page.evaluate(()=>hitMetrics)));
      assert.equal(await page.locator('kokoda-finder-ui .generated-close').evaluateAll(els=>els.some(el=>el.getRootNode().activeElement===el)),true);
    });
    await test('stationary target keeps generated placement stable across tracking',async()=>{
      await setup();
      const positions=[];
      for(let i=0;i<10;i++){
        await page.waitForTimeout(70);
        const rect=await page.locator('kokoda-finder-ui .generated-close').boundingBox();
        positions.push([rect.x,rect.y]);
      }
      assert.equal(new Set(positions.map(p=>JSON.stringify(p))).size,1,JSON.stringify(positions));
      assert.equal(await page.locator('kokoda-finder-ui').evaluate(el=>el.style.getPropertyValue('visibility')),'');
      await page.locator('kokoda-finder-ui').evaluate(el=>el.style.setProperty('visibility','visible','important'));
      await page.waitForTimeout(200);
      assert.deepEqual(await page.locator('kokoda-finder-ui').evaluate(el=>[el.style.getPropertyValue('visibility'),el.style.getPropertyPriority('visibility')]),['visible','important']);
    });
    await test('generated label excludes editable text in large selected subtree',async()=>{
      await setup();
      await page.locator('#reg-modal').evaluate(el=>{
        const textarea=document.createElement('textarea');textarea.textContent='PRIVATE_TEXTAREA';
        const editable=document.createElement('div');editable.contentEditable='true';editable.textContent='PRIVATE_EDITABLE';
        const publicText=document.createElement('span');publicText.textContent='Public notice';
        const large=document.createElement('div');large.style.display='none';
        for(let i=0;i<1500;i++){const child=document.createElement('span');child.textContent='filler';large.append(child)}
        el.prepend(textarea,editable,publicText,large);
      });
      await page.locator('kokoda-finder-ui [data-action=create]').click();
      await page.mouse.click(520,510);
      await page.locator('kokoda-finder-ui .picker-panel .primary').click();
      const labels=await page.locator('kokoda-finder-ui .generated-close').evaluateAll(els=>els.map(el=>el.getAttribute('aria-label')));
      const label=labels[labels.length-1];
      assert.doesNotMatch(label,/PRIVATE_/);
      assert.match(label,/Public notice/);
      assert.ok(label.length<70);
    });
    await test('failure notice fits 360px viewport',async()=>{
      await setup(true);
      await page.locator('kokoda-finder-ui .generated-close').click();
      await page.setViewportSize({width:360,height:740});
      const rect=await page.locator('kokoda-finder-ui .ui-status').boundingBox();
      assert.ok(rect.x>=0 && rect.y>=0 && rect.x+rect.width<=360 && rect.y+rect.height<=740,JSON.stringify(rect));
      await page.setViewportSize({width:1280,height:900});
    });
    if(failures.length) throw new Error(failures.join('\n'));
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
