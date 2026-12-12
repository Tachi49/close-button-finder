'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.env.KOKODA_TEST_OUTPUT || path.join(root, 'screenshots/review-modal'));
const fixed = process.env.KOKODA_EXPECT_MODAL_GUARD !== '0';
fs.mkdirSync(output, { recursive: true });
const html = `<!doctype html><meta charset="utf-8"><title>Modal regression fixture</title><style>
body{font:18px sans-serif}#outer{position:fixed;left:50px;top:60px;width:1100px;height:750px}dialog{width:650px;height:450px;padding:30px}#inside{margin:90px 40px 30px;padding:35px;background:#eef}#native{position:absolute;right:15px;top:15px}
</style><button id="background">Background</button><div id="outer"><dialog id="modal"><button id="native">Close dialog</button><h2>Native modal test</h2><section id="inside" aria-label="Interior content">Interior content only</section></dialog></div><script>
window.nativeClicks=0;window.backgroundClicks=0;
document.querySelector('#background').onclick=()=>window.backgroundClicks++;
document.querySelector('#native').onclick=()=>{window.nativeClicks++;document.querySelector('#modal').close();};
if(location.pathname==='/nonmodal')document.querySelector('#modal').show();
else if(location.pathname==='/role'){
 const old=document.querySelector('#modal'), replacement=document.createElement('div');
 replacement.id='modal';replacement.setAttribute('role','dialog');replacement.style.cssText='position:fixed;left:250px;top:180px;width:650px;height:450px;background:white;padding:30px';
 replacement.append(...old.childNodes);old.replaceWith(replacement);
}else document.querySelector('#modal').showModal();</script>`;
const server = http.createServer((req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end(html);});
const report={transport:'real MV3, localhost showModal fixture, no API mocks',fixedExpected:fixed,cases:[]};
let context, profile;
(async()=>{
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    profile=fs.mkdtempSync(path.join(output,'test-profile-'));
    context=await chromium.launchPersistentContext(profile,{...browserOptions(true),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging','--disable-background-networking','--no-first-run'],viewport:{width:1280,height:900},reducedMotion:'reduce'});
    const cdp=await context.browser().newBrowserCDPSession();
    report.browser=await cdp.send('Browser.getVersion');
    const loaded=await cdp.send('Extensions.loadUnpacked',{path:root});
    const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
    report.runtime=await worker.evaluate(()=>({id:chrome.runtime.id,version:chrome.runtime.getManifest().version}));
    const page=context.pages()[0];page.setDefaultTimeout(2500);
    await page.route('**/*',r=>{const u=new URL(r.request().url());return u.hostname==='127.0.0.1'||u.protocol==='chrome-extension:'&&u.hostname===loaded.id?r.continue():r.abort();});
    const ui=page.locator('kokoda-finder-ui');
    async function state(){return page.evaluate(()=>{
      const d=document.querySelector('#modal'),host=document.querySelector('kokoda-finder-ui'),s=host?.shadowRoot,notice=s?.querySelector('[role="status"]'),r=notice?.getBoundingClientRect();
      return {open:d.open,modal:d.matches(':modal'),dialogDisplay:getComputedStyle(d).display,dialogRectCount:d.getClientRects().length,outerHidden:document.querySelector('#outer').hasAttribute('data-kokoda-cbf-hidden'),dialogHidden:d.hasAttribute('data-kokoda-cbf-hidden'),insideHidden:document.querySelector('#inside').hasAttribute('data-kokoda-cbf-hidden'),uiParent:host?.parentElement?.tagName,generated:s?.querySelectorAll('.generated-close').length,undoDisabled:s?.querySelector('[data-action="undo"]')?.disabled,status:notice?.textContent,statusWidth:r?.width,statusHeight:r?.height,statusVisibility:notice&&getComputedStyle(notice).visibility,statusClipPath:notice&&getComputedStyle(notice).clipPath,nativeClicks:window.nativeClicks,backgroundClicks:window.backgroundClicks};
    });}
    for(const kind of ['dialog','ancestor','inside','nonmodal','role']){
      await page.goto(`http://127.0.0.1:${server.address().port}/${kind}`);
      const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
      await cdp.send('Extensions.triggerAction',{id:loaded.id,targetId:targetInfos.find(t=>t.url===page.url()).targetId});
      await ui.locator('[data-action="create"]').click();
      const rect=await page.locator(kind==='inside'?'#inside':'#modal').boundingBox();
      await page.mouse.click(rect.x+5,rect.y+5);
      if(kind==='ancestor')await ui.getByRole('button',{name:'範囲を広げる',exact:true}).click();
      const selected=await ui.locator('.picker-description').innerText();
      await ui.locator('.picker-panel .primary').click();
      await ui.locator('.generated-close').click();
      await page.waitForTimeout(250);
      const entry={kind,selected,afterHide:await state()};report.cases.push(entry);
      await page.screenshot({path:path.join(output,`${kind}-after-hide.png`)});
      if(kind==='nonmodal'||kind==='role'){
        assert.equal(entry.afterHide.dialogHidden,true);assert.equal(entry.afterHide.modal,false);
        await ui.locator('[data-action="undo"]').click();
        assert.equal((await state()).dialogHidden,false);assert.ok((await state()).dialogRectCount>0);
        entry.undoWorks=true;
      }else if(kind==='inside'){
        assert.equal(entry.afterHide.insideHidden,true);assert.equal(entry.afterHide.modal,true);
        await ui.locator('[data-action="undo"]').click();
        assert.equal((await state()).insideHidden,false);
        await page.locator('#native').click();assert.equal((await state()).nativeClicks,1);
        entry.undoWorks=true;entry.nativeCloseWorks=true;
      }else if(fixed){
        assert.equal(entry.afterHide.dialogHidden,false);assert.equal(entry.afterHide.outerHidden,false);
        assert.equal(entry.afterHide.generated,1);assert.ok(entry.afterHide.statusWidth>20&&entry.afterHide.statusHeight>10);
        assert.equal(entry.afterHide.modal,true);assert.equal(entry.afterHide.open,true);assert.ok(entry.afterHide.dialogRectCount>0);
        assert.equal(entry.afterHide.uiParent,'DIALOG');assert.equal(entry.afterHide.statusVisibility,'visible');assert.equal(entry.afterHide.statusClipPath,'none');
        await page.locator('#native').click();assert.equal((await state()).nativeClicks,1);
        entry.nativeCloseWorks=true;
      }else{
        assert.equal(entry.afterHide.modal,true);assert.equal(entry.afterHide.open,true);
        assert.equal(entry.afterHide.dialogRectCount,0);
        try{await ui.locator('[data-action="undo"]').click({timeout:700});entry.undoClick='succeeded';}catch(error){entry.undoClick='blocked';entry.undoError=String(error.message);}
        entry.afterUndoAttempt=await state();
        assert.equal(entry.undoClick,'blocked');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(100);
        entry.afterEscape=await state();
        if(!entry.afterEscape.modal){
          await ui.locator('[data-action="undo"]').click();
          entry.afterEscapeUndo=await state();
          entry.escapeRecoversUndo=true;
        }else entry.escapeRecoversUndo=false;
      }
    }
    report.status=fixed?'guard-passed':'defect-reproduced';
  }catch(error){report.status='failed';report.error=String(error.stack||error);process.exitCode=1;}
  finally{
    if(context)await context.close();await new Promise(resolve=>server.close(resolve));
    if(profile&&fs.existsSync(profile)){const actual=fs.realpathSync(profile);assert.equal(path.dirname(actual),fs.realpathSync(output));assert.ok(path.basename(actual).startsWith('test-profile-'));fs.rmSync(actual,{recursive:true,force:true});report.profileRemoved=true;}
    fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
  }
})();
