'use strict';
// Real native modal DOM + trusted keyboard/pointer input; preview extension transport.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {chromium,browserOptions}=require('./browser.cjs');
const root=path.resolve(process.env.KOKODA_TEST_ROOT||path.join(__dirname,'..'));
const output=path.resolve(process.env.KOKODA_TEST_OUTPUT||path.join(root,'screenshots','hidden-modal-regressions'));
fs.mkdirSync(output,{recursive:true});
const report={transport:'real native modal DOM and trusted input; preview API mocks',checks:[],errors:[]};
(async()=>{
 const browser=await chromium.launch({...browserOptions(),headless:true,args:['--disable-background-networking','--no-first-run']});
 report.browser=browser.version();
 try{
  const page=await browser.newPage({viewport:{width:1200,height:900},reducedMotion:'reduce'});page.setDefaultTimeout(3000);
  page.on('pageerror',e=>report.errors.push(e.message));
  await page.route('http://**/*',r=>r.abort());await page.route('https://**/*',r=>r.abort());
  // Record resource lifecycle without altering observer delivery or callback semantics.
  await page.addInitScript(()=>{
   const NativeMutationObserver=window.MutationObserver;window.auditObservers=[];
   window.MutationObserver=class extends NativeMutationObserver{
    constructor(callback){super(callback);this.auditRecord={active:false,targets:[]};auditObservers.push(this.auditRecord);}
    observe(target,options){super.observe(target,options);this.auditRecord.active=true;if(!this.auditRecord.targets.includes(target))this.auditRecord.targets.push(target);}
    disconnect(){super.disconnect();this.auditRecord.active=false;this.auditRecord.targets=[];}
   };
  });
  const ui=page.locator('kokoda-finder-ui');
  async function fixture({existing=true,nested=false}={}){
   await page.goto(pathToFileURL(path.join(root,'tests/preview.html')).href);
   await page.waitForFunction(()=>typeof previewApply==='function');
   await page.evaluate(async({existing,nested})=>{
    await previewApply('highlight',{manualLevel:1});document.body.replaceChildren();
    window.nativeCloses=0;window.cancelEvents=0;window.backgroundClicks=0;
    const outer=document.createElement('section');outer.id='outer';outer.setAttribute('aria-label','Outer selected range');outer.style.cssText='position:fixed;left:220px;top:190px;width:540px;height:400px;background:pink;padding:40px';outer.append('Outer selected range');document.body.append(outer);
    let parent=outer;
    if(nested){const inner=document.createElement('section');inner.id='inner';inner.setAttribute('aria-label','Inner selected range');inner.style.cssText='position:absolute;left:80px;top:90px;width:320px;height:220px;background:#eef;padding:30px';inner.textContent='Inner selected range';outer.append(inner);parent=inner;}
    window.addNative=()=>{const d=document.createElement('dialog');d.id='later-modal';d.innerHTML='<button id="native-close">Close dialog</button><input id="modal-input"><p>New native modal</p>';d.style.cssText='width:350px;height:220px';parent.append(d);d.querySelector('button').onclick=()=>{window.nativeCloses++;d.close();};d.addEventListener('cancel',()=>window.cancelEvents++);return d;};
    if(existing)addNative();
    const other=document.createElement('section');other.id='unrelated';other.setAttribute('aria-label','Unrelated hidden range');other.style.cssText='position:fixed;left:800px;top:200px;width:280px;height:220px;background:#afa';other.textContent='Unrelated range';document.body.append(other);
    const button=document.createElement('button');button.id='background-button';button.textContent='Background';button.onclick=()=>window.backgroundClicks++;document.body.append(button);
   },{existing,nested});
  }
  async function hide(selector){
   await ui.locator('[data-action=create]').click();const rect=await page.locator(selector).boundingBox();
   await page.mouse.click(rect.x+5,rect.y+5);await ui.locator('.picker-panel .primary').click();await ui.locator('.generated-close').click();
   assert.equal(await page.locator(selector).isVisible(),false,selector+' was hidden');
  }
  async function keyboardNativeClose(){
   const focus=await page.evaluate(()=>{let el=document.activeElement;while(el?.shadowRoot?.activeElement)el=el.shadowRoot.activeElement;return {tag:el?.tagName,id:el?.id,withinModal:!!el?.closest?.('#later-modal')||el?.getRootNode?.().host?.closest?.('#later-modal')!=null};});
   assert.notEqual(focus.tag,'BODY','restored modal should have usable focus');
   assert.equal(focus.withinModal,true,'focus stays within the visible native modal');
   for(let i=0;i<30;i++){if(await page.locator('#native-close').evaluate(el=>document.activeElement===el))break;await page.keyboard.press('Tab');}
   assert.equal(await page.locator('#native-close').evaluate(el=>document.activeElement===el),true,'native Close reachable with Tab');
   assert.equal(await page.evaluate(()=>nativeCloses),0,'extension must not invoke native Close');
   assert.equal(await page.evaluate(()=>cancelEvents),0,'extension must not dispatch cancel');
   await page.keyboard.press('Enter');
   assert.equal(await page.evaluate(()=>nativeCloses),1);assert.equal(await page.locator('#later-modal').evaluate(d=>d.matches(':modal')),false);
   await page.locator('#background-button').click();assert.equal(await page.evaluate(()=>backgroundClicks),1);
  }
  for(const kind of ['existing-closed','inserted-later','after-exclusion','detached-and-reinserted']){
   await fixture({existing:kind!=='inserted-later'});await hide('#outer');
   if(kind==='after-exclusion')await page.evaluate(()=>previewApply('excluded'));
   await page.evaluate(async kind=>{if(kind==='inserted-later')addNative();if(kind==='detached-and-reinserted'){const target=document.querySelector('#outer');target.remove();await Promise.resolve();document.body.append(target);}document.querySelector('#later-modal').showModal();},kind);
   await page.waitForFunction(()=>!document.querySelector('#outer').hasAttribute('data-kokoda-cbf-hidden'));
   assert.equal(await page.locator('#later-modal').isVisible(),true);assert.equal(await page.locator('#later-modal').evaluate(d=>d.matches(':modal')),true);
   assert.equal(await page.evaluate(()=>backgroundClicks),0);
   if(kind==='after-exclusion')assert.equal(await ui.count(),0,'safety restoration must not restart excluded UI');
   else assert.equal(await ui.locator('[data-action=undo]').isDisabled(),true,'automatically restored range removed from Undo');
   await keyboardNativeClose();report.checks.push({name:kind,pass:true});
  }
  await fixture();await hide('#outer');await page.evaluate(()=>document.querySelector('#later-modal').show());await page.waitForTimeout(150);
  assert.equal(await page.locator('#outer').isVisible(),false);assert.equal(await page.locator('#later-modal').evaluate(d=>d.matches(':modal')),false);
  assert.equal((await page.evaluate(()=>previewMessage({type:'UNDO_MANUAL_HIDE'}))).ok,true);assert.equal(await page.locator('#later-modal').isVisible(),true);
  report.checks.push({name:'nonmodal-show-remains-hidden-until-undo',pass:true});

  await fixture({nested:true});await hide('#unrelated');await hide('#inner');await hide('#outer');
  await page.evaluate(()=>document.querySelector('#later-modal').showModal());
  await page.waitForFunction(()=>!document.querySelector('#outer').hasAttribute('data-kokoda-cbf-hidden')&&!document.querySelector('#inner').hasAttribute('data-kokoda-cbf-hidden'));
  assert.equal(await page.locator('#later-modal').isVisible(),true);assert.equal(await page.locator('#unrelated').isVisible(),false);
  await keyboardNativeClose();assert.equal((await page.evaluate(()=>previewMessage({type:'UNDO_MANUAL_HIDE'}))).ok,true);assert.equal(await page.locator('#unrelated').isVisible(),true);
  report.checks.push({name:'nested-owned-blockers-restored-unrelated-undo-preserved',pass:true});

  await fixture();await hide('#outer');await page.evaluate(()=>{document.querySelector('#outer').setAttribute('data-kokoda-cbf-hidden','page-owned-token');document.querySelector('#later-modal').showModal();});await page.waitForTimeout(150);
  assert.equal(await page.locator('#outer').getAttribute('data-kokoda-cbf-hidden'),'page-owned-token');
  assert.equal(await page.locator('#later-modal').isVisible(),false);
  // Explicit fixture-side cleanup of the fixture's foreign token, not an extension action.
  await page.evaluate(()=>{document.querySelector('#outer').removeAttribute('data-kokoda-cbf-hidden');document.querySelector('#later-modal').close();});
  report.checks.push({name:'foreign-token-preserved',pass:true});

  for(const stop of ['undo','off']){
   await fixture();await hide('#outer');await page.evaluate(()=>previewApply('excluded'));
   assert.ok(await page.evaluate(()=>auditObservers.some(r=>r.active&&r.targets.some(t=>t.id==='outer'))),'owned hidden target safety observer remains while excluded');
   if(stop==='undo')assert.equal((await page.evaluate(()=>previewMessage({type:'UNDO_MANUAL_HIDE'}))).ok,true);
   else await page.evaluate(()=>previewApply('off'));
   assert.equal(await page.locator('#outer').isVisible(),true);
   // Test frameworks may observe Document/ShadowRoot. The extension observes
   // documentElement or its owned hidden Element roots; count that boundary.
   const remainingObservers=await page.evaluate(()=>auditObservers.filter(r=>r.active&&r.targets.some(t=>t===document.documentElement||['outer','inner','unrelated'].includes(t.id))).map(r=>r.targets.map(t=>({id:t.id,tag:t.tagName,connected:t.isConnected}))));
   report.observerCleanup={stop,remainingObservers};
   assert.equal(remainingObservers.length,0,'no observers remain once excluded/off owned-hidden set is empty');
   report.checks.push({name:stop+'-disconnects-hidden-safety-observer',pass:true});
  }
  assert.deepEqual(report.errors,[]);report.status='passed';
 }catch(error){report.status='failed';report.error=String(error.stack||error);process.exitCode=1;}
 finally{await browser.close();fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(report,null,2));}
 console.log(JSON.stringify(report,null,2));
})();
