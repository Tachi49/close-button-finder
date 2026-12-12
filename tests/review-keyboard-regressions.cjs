'use strict';
// Isolated real DOM/input test; preview transport is mocked, never personal browsing.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(process.env.KOKODA_TEST_ROOT || path.join(__dirname, '..'));
(async () => {
  const browser = await chromium.launch({ ...browserOptions(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    page.setDefaultTimeout(3000);
    await page.goto(pathToFileURL(path.join(root, 'tests/preview.html')).href);
    await page.locator('kokoda-finder-overlay .beacon').first().waitFor({ state: 'attached' });
    await page.evaluate(() => {
      previewApply('highlight', { manualLevel: 3, quiet: true });
      for (const child of [...document.body.children]) if (!child.tagName.startsWith('KOKODA-')) child.remove();
      const fixture = document.createElement('main');
      fixture.id = 'range'; fixture.setAttribute('aria-label', '広告のお知らせ');
      fixture.style.cssText = 'position:fixed;left:10px;top:160px;width:950px;height:620px;background:white';
      fixture.innerHTML = '<div hidden>HIDDEN SENTINEL</div><div style="display:none"><span>INVISIBLE CHILD</span></div><div aria-hidden="true">ARIA SENTINEL</div><div style="position:fixed;top:2000px">OFFSCREEN SENTINEL</div><a href="#wrong">リンク</a><section aria-label="選択したい広告">広告本文</section>';
      document.body.prepend(fixture);
      const transparent = document.createElement('div');
      transparent.style.cssText = 'position:fixed;top:180px;left:20px;opacity:0';
      transparent.innerHTML = '<span>ANCESTOR OPACITY SENTINEL</span>';
      fixture.prepend(transparent);
      window.pageActivations = 0;
      fixture.addEventListener('click', () => window.pageActivations++);
      fixture.addEventListener('submit', () => window.pageActivations++);
    });
    async function tabTo(selector) {
      for (let n = 0; n < 24; n++) {
        if (await page.locator(selector).evaluateAll(elements => elements.some(el => el.getRootNode().activeElement === el))) return;
        await page.keyboard.press('Tab');
      }
      assert.fail(`Keyboard focus could not reach ${selector}`);
    }
    async function activate(selector, key = 'Enter') { await tabTo(selector); await page.keyboard.press(key); }
    const ui = 'kokoda-finder-ui ';
    await activate(ui + '[data-action="create"]');
    assert.equal(await page.locator(ui + '[data-picker-direction="1"]').count(), 1, 'initial keyboard candidate control missing');
    await page.keyboard.press('Enter');
    let description = await page.locator(ui + '.picker-description').innerText();
    assert.match(description, /広告のお知らせ/);
    assert.match(description, /画面の大部分/);
    await activate(ui + '[data-picker-direction="-1"]');
    assert.match(await page.locator(ui + '.picker-description').innerText(), /^選択中: section/);
    await activate(ui + '[data-picker-direction="1"]');
    assert.match(await page.locator(ui + '.picker-description').innerText(), /^選択中: main/);
    // Loop through all visible fixture candidates; hidden/offscreen/own nodes never appear.
    const labels = [];
    for (let n = 0; n < 5; n++) {
      await activate(ui + '[data-picker-direction="1"]', 'Space');
      labels.push(await page.locator(ui + '.picker-description').innerText());
    }
    assert.ok(labels.every(label => !/SENTINEL|INVISIBLE|kokoda-finder/.test(label)), labels.join('\n'));
    assert.equal(await page.evaluate(() => window.pageActivations), 0);
    assert.equal(new URL(page.url()).hash, '');
    // Select plain non-focusable section, then generate/hide/undo using keys only.
    for (let n = 0; n < 6 && !(await page.locator(ui + '.picker-description').innerText()).startsWith('選択中: section'); n++) await activate(ui + '[data-picker-direction="1"]');
    assert.match(await page.locator(ui + '.picker-description').innerText(), /^選択中: section/);
    await tabTo(ui + '.picker-panel button:nth-of-type(3)');
    await page.keyboard.press('Enter');
    assert.match(await page.locator(ui + '.picker-description').innerText(), /^選択中: main/);
    await tabTo(ui + '.picker-panel button:nth-of-type(4)');
    await page.keyboard.press('Enter');
    assert.match(await page.locator(ui + '.picker-description').innerText(), /^選択中: section/);
    await page.setViewportSize({ width: 360, height: 740 });
    for (const box of await page.locator(ui + '.picker-panel button').evaluateAll(buttons => buttons.map(button => { const r = button.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom }; }))) {
      assert.ok(box.left >= 0 && box.right <= 360 && box.bottom <= 740, JSON.stringify(box));
    }
    await page.setViewportSize({ width: 1000, height: 800 });
    await activate(ui + '.picker-panel .primary');
    await activate(ui + '.generated-close');
    assert.equal(await page.locator('#range section').isVisible(), false);
    const focusAfterHide = await page.locator(ui + '[data-action="undo"]').evaluate(el => el.getRootNode().activeElement === el);
    await activate(ui + '[data-action="undo"]');
    assert.equal(await page.locator('#range section').isVisible(), true);
    const focusAfterFinalUndo = await page.locator(ui + '[data-action="create"]').evaluate(el => el.getRootNode().activeElement === el);
    console.log('HIDE_UNDO_FOCUS_EVIDENCE '+JSON.stringify({focusAfterHide,focusAfterFinalUndo}));
    assert.deepEqual({focusAfterHide,focusAfterFinalUndo},{focusAfterHide:true,focusAfterFinalUndo:true});
    console.log('PASS keyboard-only initial selection, visible labels, generate/hide/Undo, exclusions and no page activation');
    await activate(ui + '[data-action="create"]');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator(ui + '[data-action="create"]').evaluate(el => el.getRootNode().activeElement === el), true);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.evaluate(() => document.querySelector('#range').remove());
    await page.waitForFunction(() => !document.querySelector('kokoda-finder-ui')?.shadowRoot.querySelector('.picker-panel'));
    assert.equal(await page.locator(ui + '.generated-close').count(), 0);
    console.log('PASS Escape restores shadow focus and stale target cancellation creates no replacement close');
    await page.evaluate(() => {
      const large = document.createElement('main');
      large.id = 'large';
      large.style.cssText = 'position:fixed;top:180px;left:20px;width:500px;height:400px';
      large.innerHTML = '<textarea>PRIVATE TEXTAREA SENTINEL</textarea><div contenteditable><span>PRIVATE EDITABLE SENTINEL</span></div><input value="PRIVATE INPUT SENTINEL"><select><option>PRIVATE SELECT SENTINEL</option></select>';
      window.labelReads = 0;
      for (let n = 0; n < 500; n++) {
        const span = document.createElement('span');
        const text = document.createTextNode('x');
        Object.defineProperty(text, 'nodeValue', { get() { window.labelReads++; return n > 32 ? 'UNBOUNDED SENTINEL' : 'x'; } });
        span.append(text); large.append(span);
      }
      Object.defineProperty(large, 'textContent', { get() { throw new Error('Whole subtree label read'); } });
      document.body.prepend(large);
    });
    await activate(ui + '[data-action="create"]');
    // Count only synchronous work by the keyboard-activated picker. The normal
    // discovery observer also scans the inserted spans on its own schedule.
    await page.locator(ui + '[data-picker-direction="1"]').evaluate(next => {
      let before;
      next.addEventListener('click', () => { before = window.labelReads; }, { capture: true, once: true });
      next.addEventListener('click', () => { window.pickerReads = window.labelReads - before; }, { once: true });
    });
    await page.keyboard.press('Enter');
    const bounded = await page.locator(ui + '.picker-description').innerText();
    assert.match(bounded, /^選択中: main/);
    assert.doesNotMatch(bounded, /PRIVATE|SENTINEL/);
    // render + live-region description each do a separate bounded read.
    const pickerReads = await page.evaluate(() => window.pickerReads);
    assert.ok(pickerReads > 0 && pickerReads <= 64, 'unexpected picker label reads: ' + pickerReads);
    for (let n = 0; n < 6; n++) {
      await activate(ui + '[data-picker-direction="1"]');
      assert.doesNotMatch(await page.locator(ui + '.picker-description').innerText(), /PRIVATE|SENTINEL/);
    }
    await page.keyboard.press('Escape');
    console.log('PASS bounded large-subtree labels exclude private fields and editable descendants; ancestor opacity excluded');
    await page.evaluate(() => {
      for (const child of [...document.body.children]) if (!child.tagName.startsWith('KOKODA-')) child.remove();
      const hidden = document.createElement('div'); hidden.hidden = true;
      for (let i = 0; i < 2100; i++) hidden.append(document.createElement('span'));
      const visible = document.createElement('section');
      visible.style.cssText = 'position:fixed;top:300px;left:30px;width:200px;height:100px';
      visible.textContent = '探索を続けた先の候補';
      document.body.append(hidden, visible);
    });
    await activate(ui + '[data-action="create"]');
    await page.keyboard.press('Enter');
    const notice = page.locator(ui + '.ui-status');
    assert.match(await notice.textContent(), /探索を続けます/);
    const evidence = await notice.evaluate(el => { const r=el.getBoundingClientRect(); return {visibility:getComputedStyle(el).visibility, clipPath:getComputedStyle(el).clipPath, parent:el.parentElement.className, rect:{x:r.x,y:r.y,width:r.width,height:r.height},role:el.getAttribute('role'),live:el.getAttribute('aria-live')}; });
    console.log('PICKER_NOTICE_EVIDENCE '+JSON.stringify(evidence));
    assert.equal(evidence.visibility, 'visible');
    assert.equal(evidence.live, 'polite');
    await page.setViewportSize({width:360,height:740});
    const noticeBox=await notice.boundingBox();
    assert.ok(noticeBox.x>=0 && noticeBox.y>=0 && noticeBox.x+noticeBox.width<=360 && noticeBox.y+noticeBox.height<=740,JSON.stringify(noticeBox));
    await page.keyboard.press('Enter');
    assert.match(await page.locator(ui + '.picker-description').innerText(), /探索を続けた先の候補/);
    assert.equal(await page.locator(ui+'.picker-panel .ui-status').count(),1);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator(ui+'.action-bar .ui-status').count(),1);
    assert.equal(await page.locator(ui+'.ui-status').count(),1);
    console.log('PASS bounded-search continuation notice visible in picker and status restored after cancel');
    await page.setViewportSize({width:1000,height:800});
    await page.evaluate(() => {
      for(const child of [...document.body.children]) if(!child.tagName.startsWith('KOKODA-')) child.remove();
      const field=document.createElement('input');field.id='outside-focus';field.style.cssText='position:fixed;left:30px;top:100px';document.body.append(field);
      for(let i=0;i<2;i++){const el=document.createElement('section');el.id='focus-range-'+i;el.style.cssText=`position:fixed;left:${40+i*350}px;top:320px;width:220px;height:100px;background:white`;el.textContent='Range '+i;document.body.append(el)}
    });
    for(let i=0;i<2;i++){
      await page.locator(ui+'[data-action=create]').click();
      await page.mouse.click(60+i*350,350);
      await page.locator(ui+'.picker-panel .primary').click();
    }
    await page.keyboard.press('Enter');
    assert.equal(await page.locator(ui+'.generated-close').count(),1);
    assert.equal(await page.locator(ui+'[data-action=undo]').evaluate(el=>el.getRootNode().activeElement===el),true);
    await page.locator('#outside-focus').focus();
    // Preserve existing field focus on a trusted pointer activation to check non-stealing.
    await page.locator(ui+'.generated-close').evaluate(el=>el.addEventListener('mousedown',event=>event.preventDefault()));
    await page.locator(ui+'.generated-close').click();
    assert.equal(await page.locator('#outside-focus').evaluate(el=>document.activeElement===el),true);
    await page.locator(ui+'[data-action=undo]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator(ui+'[data-action=undo]').isDisabled(),false);
    assert.equal(await page.locator(ui+'[data-action=undo]').evaluate(el=>el.getRootNode().activeElement===el),true);
    await page.keyboard.press('Enter');
    assert.equal(await page.locator(ui+'[data-action=create]').evaluate(el=>el.getRootNode().activeElement===el),true);
    console.log('PASS remaining generated control, background pointer non-steal and intermediate/final Undo focus');
    await page.locator(ui+'[data-action=create]').click();
    await page.mouse.click(60,350);
    await page.locator(ui+'.picker-panel .primary').click();
    await page.locator('#focus-range-0').evaluate(el=>{const host=document.createElement('div');const shadow=host.attachShadow({mode:'open'});const input=document.createElement('input');shadow.append(input);el.append(host);input.focus()});
    await page.locator(ui+'.generated-close').evaluate(el=>el.addEventListener('mousedown',event=>event.preventDefault()));
    await page.locator(ui+'.generated-close').click();
    assert.equal(await page.locator(ui+'[data-action=undo]').evaluate(el=>el.getRootNode().activeElement===el),true);
    console.log('PASS focus inside hidden target open shadow moves to Undo');
    await page.goto(pathToFileURL(path.join(root, 'tests/preview.html')).href);
    await page.locator('kokoda-finder-overlay .beacon').first().waitFor({state:'attached'});
    await page.evaluate(()=>{
      previewApply('highlight',{manualLevel:1});
      for(const child of [...document.body.children]) if(!child.tagName.startsWith('KOKODA-')) child.remove();
      const target=document.createElement('section');target.id='limit-target';target.textContent='Limit fixture';target.style.cssText='position:fixed;left:200px;top:300px;width:300px;height:120px;background:white';document.body.append(target);
    });
    const notices=[];
    async function selectLimit(){await page.locator(ui+'[data-action=create]').click();await page.mouse.click(230,350)}
    async function readNotice(kind){const result=await page.locator(ui+'.ui-status').evaluate(el=>({text:el.textContent,visibility:getComputedStyle(el).visibility,clip:getComputedStyle(el).clipPath,width:el.getBoundingClientRect().width}));notices.push({kind,...result})}
    await selectLimit();
    assert.equal(await page.locator(ui+'.picker-panel button').filter({hasText:'範囲を狭める'}).isDisabled(),true,'narrow limit is not user reachable');
    await page.locator(ui+'.picker-panel button').filter({hasText:'範囲を広げる'}).click();
    await readNotice('widen-limit');
    await page.keyboard.press('Escape');
    for(let i=0;i<6;i++){await selectLimit();await page.locator(ui+'.picker-panel .primary').click()}
    assert.equal(await page.locator(ui+'.generated-close').count(),5);
    await readNotice('five-limit');
    // End highlight clears generated controls, then use a synchronous DOM-removal race.
    await page.evaluate(()=>{previewApply('normal');previewApply('highlight',{manualLevel:1})});
    await selectLimit();
    await page.locator(ui+'.picker-panel .primary').evaluate(el=>el.addEventListener('click',()=>document.querySelector('#limit-target').remove(),{capture:true,once:true}));
    await page.locator(ui+'.picker-panel .primary').click();
    await readNotice('target-gone');
    console.log('LIMIT_NOTICE_EVIDENCE '+JSON.stringify(notices));
    assert.ok(notices.every(n=>n.visibility==='visible'&&n.clip==='none'&&n.width>10),JSON.stringify(notices));
    console.log('PASS reachable rejection/limit notices visible; narrow limit disabled');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
