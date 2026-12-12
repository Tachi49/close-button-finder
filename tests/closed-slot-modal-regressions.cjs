'use strict';
// Real MV3, localhost and retained fixture references. Closed roots remain closed.
// Focus setup is programmatic; Enter/Space/clicks use trusted headless input.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {chromium,browserOptions}=require('./browser.cjs');
const root=path.resolve(process.env.KOKODA_EXTENSION_PATH||path.join(__dirname,'..'));
const output=path.resolve(process.env.KOKODA_TEST_OUTPUT||path.join(root,'screenshots','closed-slot-modal'));
fs.mkdirSync(output,{recursive:true});
const fixture=`<!doctype html><meta charset="utf-8"><title>Local closed-slot modal test</title>
<style>#target{position:fixed;left:550px;top:450px;width:350px;height:250px;background:pink}</style>
<section id="target" aria-label="Unrelated selected range">Unrelated selected range</section><script>
window.slotFixture=(()=>{
 const kind=location.pathname.slice(1),roots=[],dialogs=new Map(),buttons=new Map(),nativeEvents=[];
 const transparent=kind!=='default';
 const styles='dialog{position:fixed;left:80px;top:100px;margin:0;width:300px;height:180px}dialog::backdrop{pointer-events:'+(transparent?'none':'auto')+'}';
 const styleFor=root=>{const s=document.createElement('style');s.textContent=styles;root.append(s);};
 function component(id,parent=document.body){
  const host=document.createElement('div');host.id='host-'+id;parent.append(host);
  let mount=host;
  if(kind==='nested'){const outer=host.attachShadow({mode:'closed'});roots.push(outer);mount=document.createElement('div');outer.append(mount);}
  const shadow=mount.attachShadow({mode:'closed',...(kind==='manual'?{slotAssignment:'manual'}:{})});roots.push(shadow);styleFor(shadow);return {host:mount,root:shadow};
 }
 function buttonFor(id,host,slot){
  const button=document.createElement('button');button.type='button';button.id='native-'+id;button.slot=slot;button.textContent='Native Close '+id;button.style.cssText='display:block;width:100%;height:100%';
  button.onclick=e=>{nativeEvents.push({id,trusted:e.isTrusted});dialogs.get(id).close();};host.append(button);buttons.set(id,button);return button;
 }
 function add(id,component){
  const dialog=document.createElement('dialog');dialog.id='dialog-'+id;
  const slot=document.createElement('slot');slot.name='control-'+id;dialog.append(slot);component.root.append(dialog);dialogs.set(id,dialog);
  const button=buttonFor(id,component.host,slot.name);if(kind==='manual')slot.assign(button);
 }
 if(kind==='ancestor'){
  const outer=component('outer'),dialog=document.createElement('dialog');dialog.id='dialog-b';dialogs.set('b',dialog);outer.root.append(dialog);
  const close=document.createElement('button');close.type='button';close.textContent='Outer Close';close.onclick=e=>{nativeEvents.push({id:'b',trusted:e.isTrusted});dialog.close();};dialog.append(close);buttons.set('b',close);
  add('a',component('inner',dialog));
 }else if(kind==='shared'){
  const shared=component('shared');add('a',shared);add('b',shared);
 }else {add('a',component('a'));add('b',component('b'));}
 function open(){dialogs.get('b').showModal();dialogs.get('a').showModal();document.activeElement?.blur();dialogs.get('a').blur();}
 function ui(){return [document,...roots].flatMap(r=>[...r.querySelectorAll('kokoda-finder-ui')])[0]||null;}
 function control(selector){return ui()?.shadowRoot?.querySelector(selector)||null;}
 function state(){const host=ui();return {mount:host?.parentElement?.id||null,uiCount:[document,...roots].reduce((n,r)=>n+r.querySelectorAll('kokoda-finder-ui').length,0),picker:!!control('.picker-panel'),shield:!!control('.selection-shield'),nativeEvents:[...nativeEvents],assignedSlotNull:buttons.get('a').assignedSlot===null,modals:[...dialogs].map(([id,d])=>({id,modal:d.matches(':modal')})),targetHidden:document.querySelector('#target').hasAttribute('data-kokoda-cbf-hidden')};}
 if(kind!=='dynamic')open();
 return {ui,control,state,open,dialogs,buttons,roots,
  focusControl(selector){const c=control(selector);c?.focus({preventScroll:true});return !!c&&c.getRootNode().activeElement===c;},
  focusNative(id){const b=buttons.get(id);b.focus({preventScroll:true});return b.getRootNode().activeElement===b;}
 };
})();
</script>`;
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end(fixture);});
const report={checks:[],errors:[],transport:'real MV3 in fresh headless Chrome; closed roots inspected only via fixture references; trusted key/click controls',limits:['No generic Shadow DOM picker/detector support claim.','Native root hit records are consumed at most32 per candidate; browser-native hit testing/allocation itself is not a12ms operation guarantee.']};
let context;
(async()=>{try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const profile=fs.mkdtempSync(path.join(output,'profile-'));report.profile=profile;
 context=await chromium.launchPersistentContext(profile,{...browserOptions(true),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging','--disable-background-networking','--no-first-run'],viewport:{width:1200,height:900},reducedMotion:'reduce'});
 const cdp=await context.browser().newBrowserCDPSession();report.browser=await cdp.send('Browser.getVersion');const {id}=await cdp.send('Extensions.loadUnpacked',{path:root});
 const options=await context.newPage();await options.goto('chrome-extension://'+id+'/options.html');assert.equal((await options.evaluate(()=>chrome.runtime.sendMessage({type:'SET_MANUAL_LEVEL',level:1}))).ok,true);await options.close();
 const page=context.pages()[0];page.setDefaultTimeout(5000);page.on('pageerror',e=>report.errors.push(e.message));
 async function action(){const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});await cdp.send('Extensions.triggerAction',{id,targetId:targetInfos.find(t=>t.url===page.url()).targetId});}
 async function mounted(id){await page.waitForFunction(id=>slotFixture.state().mount==='dialog-'+id,id);assert.equal(await page.evaluate(()=>slotFixture.state().uiCount),1);}
 async function enter(selector){await page.waitForFunction(selector=>{const c=slotFixture.control(selector);return c&&!c.disabled&&getComputedStyle(c.closest('.action-bar')||c).position==='fixed';},selector);assert.equal(await page.evaluate(selector=>slotFixture.focusControl(selector),selector),true,'control must focus: '+selector);await page.keyboard.press('Enter');}
 async function createFallback(){await enter('[data-action=create]');assert.equal(await page.evaluate(()=>slotFixture.state().picker||slotFixture.state().shield),false);assert.equal(await page.evaluate(()=>slotFixture.control('[role=status]').classList.contains('ui-status-visible')),true);}
 async function nativeClose(id){assert.equal(await page.evaluate(id=>slotFixture.focusNative(id),id),true);await page.keyboard.press('Enter');await page.waitForFunction(id=>!slotFixture.dialogs.get(id).matches(':modal'),id);const clicks=await page.evaluate(id=>slotFixture.state().nativeEvents.filter(e=>e.id===id),id);assert.equal(clicks.length,1);assert.equal(clicks[0].trusted,true);}
 for(const kind of ['default','transparent','manual','nested','shared','ancestor','dynamic']){
  try{
   await page.goto('http://127.0.0.1:'+server.address().port+'/'+kind);await page.waitForLoadState('networkidle');await action();
   if(kind==='dynamic'){
    const ui=page.locator('kokoda-finder-ui');await ui.locator('[data-action=create]').click();const box=await page.locator('#target').boundingBox();await page.mouse.click(box.x+12,box.y+12);await ui.locator('.picker-panel .primary').click();await ui.locator('.generated-close').click();assert.equal(await page.locator('#target').isVisible(),false);await page.evaluate(()=>slotFixture.open());
   }
   await mounted('a');await createFallback();
   for(let i=0;i<4;i++){await page.waitForTimeout(80);assert.equal(await page.evaluate(()=>slotFixture.control('[data-action=create]').getRootNode().activeElement===slotFixture.control('[data-action=create]')),true);}
   if(kind==='dynamic'){await enter('[data-action=undo]');assert.equal(await page.locator('#target').isVisible(),true);assert.equal(await page.evaluate(()=>slotFixture.dialogs.get('a').matches(':modal')),true);}
   await nativeClose('a');await mounted('b');await createFallback();
   await enter('[data-action=end]');await page.waitForFunction(()=>slotFixture.state().uiCount===0);await nativeClose('b');
   report.checks.push({name:kind,pass:true,state:await page.evaluate(()=>slotFixture.state())});
  }catch(e){report.checks.push({name:kind,pass:false,error:String(e.stack||e),state:await page.evaluate(()=>slotFixture.state()).catch(()=>null)});}
 }
 assert.deepEqual(report.errors,[]);report.status=report.checks.every(c=>c.pass)?'passed':'failed';if(report.status==='failed')process.exitCode=1;
}catch(e){report.status='failed';report.error=String(e.stack||e);process.exitCode=1;}finally{if(context)await context.close();await new Promise(r=>server.close(r));fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}})();
