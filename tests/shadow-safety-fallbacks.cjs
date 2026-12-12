'use strict';
// Real DOM and trusted input with preview APIs. The preview dom accessor can
// expose open roots only: this suite is NOT evidence of real closed-root access.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {chromium,browserOptions}=require('./browser.cjs');
const root=path.resolve(process.env.KOKODA_TEST_ROOT||path.join(__dirname,'..'));
const output=path.resolve(process.env.KOKODA_TEST_OUTPUT||path.join(root,'screenshots','shadow-safety-fallbacks'));
fs.mkdirSync(output,{recursive:true});
const report={transport:'real DOM/trusted input; preview extension API and open-root-only dom mock',lifecycle:'synthetic persisted pagehide/pageshow event replay; not a real BFCache navigation',checks:[],errors:[]};
(async()=>{
 const browser=await chromium.launch({...browserOptions(),headless:true,args:['--disable-background-networking','--no-first-run']});report.browser=browser.version();
 try{
  const page=await browser.newPage({viewport:{width:1200,height:900},reducedMotion:'reduce'});page.setDefaultTimeout(6000);page.on('pageerror',e=>report.errors.push(e.message));
  await page.route('http://**/*',r=>r.abort());await page.route('https://**/*',r=>r.abort());
  await page.addInitScript(()=>{
   window.auditTimers=[];
   const nativeTimeout=window.setTimeout,nativeClearTimeout=window.clearTimeout,nativeInterval=window.setInterval,nativeClearInterval=window.clearInterval;
   window.setTimeout=function(callback,delay,...args){const record={kind:'timeout',delay:Number(delay)||0,active:true};const wrapped=(...values)=>{record.active=false;return typeof callback==='function'?callback(...values):undefined;};record.id=nativeTimeout(wrapped,delay,...args);auditTimers.push(record);return record.id;};
   window.clearTimeout=function(id){for(const r of auditTimers)if(r.id===id)r.active=false;return nativeClearTimeout(id);};
   window.setInterval=function(callback,delay,...args){const record={kind:'interval',delay:Number(delay)||0,active:true};record.id=nativeInterval(callback,delay,...args);auditTimers.push(record);return record.id;};
   window.clearInterval=function(id){for(const r of auditTimers)if(r.id===id)r.active=false;return nativeClearInterval(id);};
  });
  const ui=page.locator('kokoda-finder-ui');
  async function fixture(){
   await page.goto(pathToFileURL(path.join(root,'tests/preview.html')).href);await page.waitForFunction(()=>typeof previewApply==='function');
   await page.evaluate(async()=>{
    await previewApply('highlight',{manualLevel:1});document.body.replaceChildren();window.nativeCloses=0;window.backgroundClicks=0;
    const target=document.createElement('section');target.id='target';target.setAttribute('aria-label','Selected safety test range');target.style.cssText='position:fixed;left:220px;top:190px;width:500px;height:360px;background:pink;padding:30px';target.append('Selected safety test range');document.body.append(target);
    const modal=document.createElement('dialog');modal.id='native-modal';modal.innerHTML='<button id="native-close">Close native modal</button><input>';modal.style.cssText='width:350px;height:220px';modal.querySelector('button').onclick=()=>{nativeCloses++;modal.close();};target.append(modal);
    const unrelated=document.createElement('section');unrelated.id='unrelated';unrelated.setAttribute('data-kokoda-cbf-hidden','foreign-page-token');unrelated.textContent='Foreign hidden marker';document.body.append(unrelated);
    const button=document.createElement('button');button.id='background';button.textContent='Background';button.onclick=()=>backgroundClicks++;document.body.append(button);
   });
  }
  async function create(){await ui.locator('[data-action=create]').click();await page.mouse.click(225,195);await ui.locator('.picker-panel .primary').click();await ui.locator('.generated-close').waitFor({state:'visible'});}
  async function hide(){await create();await ui.locator('.generated-close').click();assert.equal(await page.locator('#target').isVisible(),false);}
  async function visibleNotice(){
   const notice=await ui.locator('[role=status]').evaluate(el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return {text:el.textContent,width:r.width,height:r.height,visibility:s.visibility,clipPath:s.clipPath};});
   assert.ok(notice.width>30&&notice.height>10,'refusal has visible notice');assert.equal(notice.visibility,'visible');assert.equal(notice.clipPath,'none');assert.ok(notice.text.trim().length>3);return notice;
  }
  const polls=()=>page.evaluate(()=>auditTimers.filter(r=>r.active&&r.delay===250).length);
  async function stopped(){assert.equal(await polls(),0,'no250ms safety poll remains');}
  async function resumeWithoutModal(){
   await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
   await page.waitForFunction(()=>auditTimers.filter(r=>r.active&&r.delay===250).length===1);
   assert.equal(await page.locator('#target').isVisible(),false,'unchanged hidden range survives persisted resume');
  }
  for(const fault of ['missing','throws']){
   await fixture();await create();
   await page.evaluate(fault=>{if(fault==='missing')delete chrome.dom;else chrome.dom={openOrClosedShadowRoot(){throw new Error('synthetic dom capability failure');}};},fault);
   await ui.locator('.generated-close').click();
   assert.equal(await page.locator('#target').getAttribute('data-kokoda-cbf-hidden'),null,'missing/failed capability must refuse hide');
   assert.equal(await page.locator('#target').isVisible(),true);assert.equal(await ui.locator('[data-action=undo]').isDisabled(),true);
   report.checks.push({name:'capability-'+fault+'-refuses-hide',notice:await visibleNotice(),pass:true});
  }
  for(const tree of ['light','open-shadow']){
   await fixture();await page.evaluate(tree=>{
    const target=document.querySelector('#target'),fragment=document.createDocumentFragment();
    const count=tree==='light'?10000:5000;for(let i=0;i<count;i++)fragment.append(document.createElement('div'));target.prepend(fragment);
    if(tree==='open-shadow'){const host=document.createElement('div');target.prepend(host);const shadow=host.attachShadow({mode:'open'}),more=document.createDocumentFragment();for(let i=0;i<5000;i++)more.append(document.createElement('div'));shadow.append(more);}
   },tree);
   await create();await ui.locator('.generated-close').click();
   assert.equal(await page.locator('#target').getAttribute('data-kokoda-cbf-hidden'),null);assert.equal(await page.locator('#target').isVisible(),true);
   report.checks.push({name:tree+'-total-element-budget-refuses-hide',notice:await visibleNotice(),pass:true});
  }
  for(const fault of ['missing','throws']){
   await fixture();await hide();
   await page.evaluate(fault=>{if(fault==='missing')delete chrome.dom;else chrome.dom={openOrClosedShadowRoot(){throw new Error('synthetic lost capability');}};},fault);
   await page.waitForFunction(()=>!document.querySelector('#target').hasAttribute('data-kokoda-cbf-hidden'));
   assert.equal(await page.locator('#target').isVisible(),true);await stopped();
   assert.equal(await ui.locator('[data-action=undo]').isDisabled(),true);
   report.checks.push({name:'capability-'+fault+'-after-hide-restores-and-stops',notice:await visibleNotice(),pass:true});
  }
  await fixture();await hide();
  await page.evaluate(()=>{window.detachedRange=document.querySelector('#target');detachedRange.remove();});
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(()=>detachedRange.hasAttribute('data-kokoda-cbf-hidden')),true);
  await page.evaluate(()=>{document.body.append(detachedRange);document.querySelector('#native-modal').showModal();});
  await page.waitForFunction(()=>!document.querySelector('#target').hasAttribute('data-kokoda-cbf-hidden'));
  assert.equal(await page.locator('#native-modal').isVisible(),true);await page.locator('#native-close').click();await stopped();
  report.checks.push({name:'detached-owned-range-reinserted-with-modal-restores',pass:true});
  await fixture();await hide();
  await page.evaluate(()=>{const fragment=document.createDocumentFragment();for(let i=0;i<10000;i++)fragment.append(document.createElement('div'));document.querySelector('#target').prepend(fragment);document.querySelector('#native-modal').showModal();});
  await page.waitForFunction(()=>!document.querySelector('#target').hasAttribute('data-kokoda-cbf-hidden'));
  assert.equal(await page.locator('#native-modal').isVisible(),true);assert.equal(await page.locator('#native-modal').evaluate(el=>el.matches(':modal')),true);assert.equal(await page.evaluate(()=>nativeCloses),0,'safety recovery must not close native modal');assert.equal(await page.locator('#unrelated').getAttribute('data-kokoda-cbf-hidden'),'foreign-page-token');
  await page.locator('#native-close').click();assert.equal(await page.evaluate(()=>nativeCloses),1);
  report.checks.push({name:'growth-budget-restores-owned-range-preserves-native-state-and-foreign-token',pass:true});

  await fixture();await page.evaluate(()=>{
   const fake=document.createElement('kokoda-finder-ui');fake.id='page-owned-fake-ui';
   const shadow=fake.attachShadow({mode:'open'}),dialog=document.createElement('dialog');dialog.id='fake-native-modal';dialog.style.pointerEvents='auto';dialog.innerHTML='<button id="fake-native-close">Fake native close</button><p>Page-owned component</p>';window.fakeNativeCloses=0;dialog.querySelector('button').onclick=()=>{fakeNativeCloses++;dialog.close();};shadow.append(dialog);document.querySelector('#target').append(fake);window.fakeDialog=dialog;
  });
  await hide();await page.evaluate(()=>fakeDialog.showModal());
  await page.waitForFunction(()=>!document.querySelector('#target').hasAttribute('data-kokoda-cbf-hidden'));
  assert.equal(await page.evaluate(()=>fakeDialog.matches(':modal')&&fakeDialog.getClientRects().length>0),true);
  assert.equal(await page.evaluate(()=>fakeNativeCloses),0);assert.equal(await page.locator('#unrelated').getAttribute('data-kokoda-cbf-hidden'),'foreign-page-token');
  await page.locator('#page-owned-fake-ui').getByRole('button',{name:'Fake native close',exact:true}).click();assert.equal(await page.evaluate(()=>fakeNativeCloses),1);
  report.checks.push({name:'page-owned-fake-extension-tag-is-not-excluded-from-safety-scan',pass:true});

  for(const finish of ['undo','off']){
   await fixture();await hide();await page.evaluate(()=>previewApply('excluded'));assert.equal(await ui.count(),0);
   await page.waitForFunction(()=>auditTimers.filter(r=>r.active&&r.delay===250).length===1);
   if(finish==='undo')assert.equal((await page.evaluate(()=>previewMessage({type:'UNDO_MANUAL_HIDE'}))).ok,true);
   else await page.evaluate(()=>previewApply('off'));
   await stopped();assert.equal(await page.locator('#target').isVisible(),true);report.checks.push({name:finish+'-cleans-up-last-hidden-safety-poll',pass:true});
  }
  await fixture();await page.evaluate(()=>previewApply('excluded'));assert.equal(await ui.count(),0);await stopped();report.checks.push({name:'no-ui-no-hidden-no-safety-poll',pass:true});

  await fixture();await hide();await page.evaluate(()=>previewApply('excluded'));
  for(let i=0;i<3;i++){
   await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));await stopped();assert.notEqual(await page.locator('#target').getAttribute('data-kokoda-cbf-hidden'),null);
   await resumeWithoutModal();
  }
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));await stopped();
  await page.evaluate(()=>document.querySelector('#native-modal').showModal());await page.waitForTimeout(100);assert.equal(await page.locator('#target').isVisible(),false,'persisted pagehide keeps ownership while safety work is suspended');
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await page.waitForFunction(()=>!document.querySelector('#target').hasAttribute('data-kokoda-cbf-hidden'));
  assert.equal(await page.locator('#native-modal').isVisible(),true);assert.equal(await page.locator('#native-modal').evaluate(el=>el.matches(':modal')),true);assert.equal(await ui.count(),0,'excluded resume does not recreate toolbar');await stopped();
  await page.locator('#native-close').click();await page.locator('#background').click();assert.equal(await page.evaluate(()=>backgroundClicks),1);report.checks.push({name:'persisted-lifecycle-suspends-rearms-once-and-rescues-new-modal',pass:true});
  assert.deepEqual(report.errors,[]);report.status='passed';
 }catch(error){report.status='failed';report.error=String(error.stack||error);process.exitCode=1;}
 finally{await browser.close();fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(report,null,2));}
 console.log(JSON.stringify(report,null,2));
})();
