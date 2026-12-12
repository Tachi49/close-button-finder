'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {chromium,browserOptions}=require('./browser.cjs');
const root=path.resolve(process.env.KOKODA_EXTENSION_PATH||path.join(__dirname,'..'));
const output=path.resolve(process.env.KOKODA_TEST_OUTPUT||path.join(root,'screenshots/modal-order'));
fs.mkdirSync(output,{recursive:true});
const fixture=`<!doctype html><meta charset="utf-8"><style>body{font:18px sans-serif}dialog{width:600px;height:400px;padding:35px}dialog button{width:60px;height:40px;position:absolute;right:12px;top:12px}#target{position:fixed;left:200px;top:200px;width:300px;height:180px;background:pink}</style><button id="outside">Outside</button><section id="target">Range</section><dialog id="d1"><button aria-label="Close" onclick="this.closest('dialog').close()">×</button>One</dialog><dialog id="d2"><button aria-label="Close" onclick="this.closest('dialog').close()">×</button>Two</dialog><script>if(location.pathname==='/initial'){d2.showModal();d1.showModal()}</script>`;
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end(fixture);});
const report={transport:'real MV3; isolated headless profile; localhost fixtures',checks:[],errors:[]};
let context,profile;
(async()=>{try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 profile=fs.mkdtempSync(path.join(output,'test-profile-'));
 context=await chromium.launchPersistentContext(profile,{...browserOptions(true),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging','--disable-background-networking','--no-first-run'],viewport:{width:1100,height:800},reducedMotion:'reduce'});
 const cdp=await context.browser().newBrowserCDPSession();report.browser=await cdp.send('Browser.getVersion');
 const {id}=await cdp.send('Extensions.loadUnpacked',{path:root});
 const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
 await worker.evaluate(()=>chrome.storage.local.set({manualLevel:1}));
 const page=context.pages()[0];page.setDefaultTimeout(4000);page.on('pageerror',e=>report.errors.push(e.message));
 await page.route('**/*',r=>{const u=new URL(r.request().url());return u.hostname==='127.0.0.1'||u.protocol==='chrome-extension:'?r.continue():r.abort();});
 const ui=page.locator('kokoda-finder-ui');
 async function reset(route='/'){
  await page.goto(`http://127.0.0.1:${server.address().port}${route}`);
  const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
  await cdp.send('Extensions.triggerAction',{id,targetId:targetInfos.find(t=>t.url===page.url()).targetId});
  await ui.locator('[data-action=create]').waitFor();
 }
 async function checkMount(expected,label){
  await page.waitForFunction(id=>document.querySelector('kokoda-finder-ui')?.parentElement===(id?document.getElementById(id):document.documentElement),expected);
  await ui.locator('[data-action=create]').click();await ui.locator('.picker-panel').waitFor({state:'visible'});
  await page.keyboard.press('Escape');assert.equal(await ui.locator('.picker-panel').count(),0);
  if(expected)assert.equal(await page.locator('#'+expected).evaluate(d=>d.matches(':modal')),true,'picker Esc must only cancel selection');
  report.checks.push(label);
 }
 await reset();
 await page.evaluate(()=>{d2.showModal();d1.showModal();});await checkMount('d1','reverse DOM opening order: toolbar operable');
 await page.waitForFunction(()=>{const b=d1.querySelector('button').getBoundingClientRect();return [...(document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelectorAll('.beacon')||[])].some(e=>Math.abs(parseFloat(e.style.left)-(b.left+b.width/2))<1&&Math.abs(parseFloat(e.style.top)-(b.top+b.height/2))<1);});
 report.checks.push('foreground close button is highlighted');
 await page.evaluate(()=>d1.close());await checkMount('d2','close top modal returns to lower modal');
 await page.evaluate(()=>{d2.close();d1.showModal();d2.showModal();});await checkMount('d2','forward DOM opening order');
 await page.evaluate(()=>d2.remove());await checkMount('d1','removing open modal rescues existing UI host');
 await page.evaluate(()=>d1.close());await checkMount(null,'all closed returns UI to document');
 await reset('/initial');await checkMount('d1','initial content injection after both modals already open');
 await ui.locator('[data-action=create]').focus();await page.waitForTimeout(300);
 assert.equal(await ui.locator('[data-action=create]').evaluate(e=>e.getRootNode().activeElement===e),true);report.checks.push('repeated modal hit testing preserves toolbar keyboard focus');
 await reset();await page.evaluate(async()=>{d1.showModal();await Promise.resolve();d2.showModal();await new Promise(requestAnimationFrame);d2.close();d1.close();d2.showModal();});await checkMount('d2','microtask and animation-frame open/close');
 await page.evaluate(()=>{d2.close();d1.append(d2);d1.showModal();d2.showModal();});await checkMount('d2','nested foreground modal');
 await page.evaluate(()=>{const p=document.createElement('div');p.id='site-popover';p.popover='manual';p.textContent='Site popover';d2.append(p);p.showPopover();});await checkMount('d2','site popover over modal retains usable extension controls');
 await page.keyboard.press('Escape');await page.waitForFunction(()=>!d2.matches(':modal'));await checkMount('d1','native Esc remains effective outside picker');
 await page.evaluate(()=>{const f=document.createElement('iframe');f.id='child';f.srcdoc='<dialog id="child-dialog"><button onclick="this.closest(\'dialog\').close()">Close</button></dialog><script>document.querySelector(\'dialog\').showModal()<\/script>';d1.append(f);});
 await page.frameLocator('#child').locator('dialog:modal').waitFor();await checkMount('d1','iframe modal does not move parent toolbar');
 assert.equal(await page.frameLocator('#child').locator('kokoda-finder-ui').count(),0);await page.frameLocator('#child').getByRole('button',{name:'Close',exact:true}).click();report.checks.push('iframe native close remains independently operable');
 await reset();
 await page.evaluate(()=>{document.querySelector('#outside').onclick=()=>document.body.requestFullscreen();});
 await page.locator('#outside').click();await page.waitForFunction(()=>document.fullscreenElement===document.body);
 await page.evaluate(()=>d1.showModal());await checkMount('d1','fullscreen page with native modal retains usable controls');
 await page.evaluate(async()=>{d1.close();await document.exitFullscreen();});await checkMount(null,'leaving fullscreen restores ordinary placement');
 await reset();
 await ui.locator('[data-action=create]').click();await page.mouse.click(300,300);await ui.locator('.picker-panel .primary').click();
 await page.locator('#target').evaluate(e=>e.remove());
 await page.waitForFunction(()=>document.querySelector('kokoda-finder-ui').shadowRoot.activeElement?.dataset.action==='create');report.checks.push('focused disappearing generated target returns focus to Create');
 await reset();await ui.locator('[data-action=create]').click();await page.mouse.click(300,300);await ui.locator('.picker-panel .primary').click();
 await page.locator('#outside').focus();await page.locator('#target').evaluate(e=>e.remove());await page.waitForTimeout(200);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'outside');report.checks.push('target disappearance does not steal unrelated page focus');
 for(const endHighlight of [false,true]){
  await reset();await page.evaluate(()=>document.querySelector('#target').append(d1));
  await ui.locator('[data-action=create]').click();await page.mouse.click(300,300);await ui.locator('.picker-panel .primary').click();await ui.locator('.generated-close').click();
  assert.equal(await page.locator('#target').isVisible(),false);
  if(endHighlight)await ui.locator('[data-action=end]').click();
  await page.evaluate(()=>d1.showModal());
  await page.waitForFunction(()=>!document.querySelector('#target').hasAttribute('data-kokoda-cbf-hidden')&&d1.getClientRects().length>0);
  await page.locator('#d1 > button[aria-label="Close"]').click();assert.equal(await page.locator('#d1').evaluate(d=>d.matches(':modal')),false);
  report.checks.push(endHighlight?'later modal restores range after highlight ended':'later modal restores hidden range in real MV3');
 }
 assert.deepEqual(report.errors,[]);report.status='passed';
}catch(e){report.status='failed';report.error=e.stack;process.exitCode=1;}finally{
 if(context)await context.close();await new Promise(r=>server.close(r));
 if(profile){const actual=fs.realpathSync(profile);assert.equal(path.dirname(actual),fs.realpathSync(output));assert.ok(path.basename(actual).startsWith('test-profile-'));fs.rmSync(actual,{recursive:true,force:true});}
 fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}})();
