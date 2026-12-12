'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const root = path.resolve(process.env.KOKODA_REVIEW_ROOT || path.join(__dirname, '..'));
const output = process.env.KOKODA_DETECTION_OUTPUT;

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.KOKODA_BROWSER_PATH, headless: true });
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.setContent(`<div role="dialog">
      <button id="hiddenLabel" aria-label="Open"><span aria-label="Close" hidden></span>Open</button>
      <button id="hiddenText"><span hidden>Close</span></button>
      <button id="cssHidden" aria-label="Open"><span style="display:none" aria-label="Close"></span>Open</button>
      <button id="transparent" aria-label="Open"><span style="opacity:0" aria-label="Close">Close</span>Open</button>
      <button id="invisible" aria-label="Open"><span style="visibility:hidden" aria-label="Close">Close</span>Open</button>
      <button id="ariaHidden" aria-label="Open"><span aria-hidden="true" aria-label="Close">Close</span>Open</button>
      <button id="inert" aria-label="Open"><span inert aria-label="Close">Close</span>Open</button>
      <button id="editable" aria-label="Open"><span contenteditable="true" aria-label="Close">Edit</span>Open</button>
      <div aria-disabled="true"><button id="disabled" aria-label="Close">Close</button></div>
      <button id="large">Open</button>
      <button id="visibleSvg"><svg aria-label="Close" width="12" height="12"></svg></button>
      <button id="contents"><span style="display:contents"><span aria-label="Close">×</span></span></button>
      <button id="accessible"><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)" aria-label="Close">Close</span></button>
      <button id="restoredVisibility"><span style="visibility:hidden"><span style="visibility:visible" title="Close">×</span></span></button>
      <button id="normal" aria-label="Close">×</button>
      <button id="japanese">閉じる</button>
      <button id="title" title="Close window">Done</button>
      <button id="comment"><!-- framework marker -->Close</button>
      <input id="inputButton" type="button" value="Close">
      <input id="inputSubmit" type="submit" value="閉じる">
      <input id="privateInput" type="password" aria-label="Close" value="Close">
      <input id="roleField" type="text" role="button" aria-label="Close" value="Close">
      <input id="rolePassword" type="password" role="button" value="Close">
      <button id="labelledbyOnly" aria-labelledby="externalLabel"></button><span id="externalLabel">Close</span>
    </div>`);
    await page.evaluate(() => {
      for (let index = 0; index < 10000; index += 1) {
        const child = document.createElement('span');
        child.setAttribute('title', index === 9999 ? 'Close' : 'item');
        document.querySelector('#large').append(child);
      }
      window.liveValueReads = 0;
      for (const input of document.querySelectorAll('input')) {
        Object.defineProperty(input, 'value', { get() { window.liveValueReads += 1; throw new Error('live input value read'); } });
      }
    });
    await page.addScriptTag({ path: path.join(root, 'detector.js') });
    const cases = await page.evaluate(() => {
      const expected = {
        hiddenLabel: false, hiddenText: false, cssHidden: false, transparent: false,
        invisible: false, ariaHidden: false, inert: false, editable: false, disabled: false, large: false,
        visibleSvg: true, contents: true, accessible: true, restoredVisibility: true,
        normal: true, japanese: true, title: true, comment: true, inputButton: true, inputSubmit: true,
        privateInput: false, roleField: false, rolePassword: false, labelledbyOnly: false
      };
      return Object.entries(expected).map(([id, expect]) => {
        const element = document.getElementById(id);
        const candidate = KokodaDetector.assess(element);
        return { id, expect, proof: KokodaDetector.evidence(element, true), candidate: !!candidate, normal: KokodaDetector.shouldHighlight(candidate, 'normal') };
      });
    });
    const liveValueReads = await page.evaluate(() => window.liveValueReads);
    const runtime = await browser.newPage();
    runtime.on('pageerror', error => pageErrors.push(error.message));
    await runtime.goto(pathToFileURL(path.join(root, 'tests/preview.html')).href);
    await runtime.waitForFunction(() => typeof previewApply === 'function');
    await runtime.evaluate(async () => {
      await previewApply('off');
      document.body.innerHTML = '<section role="dialog"><div id="visibility-owner" class="inactive"><button aria-label="Open"><span aria-label="Close"></span>Open</button></div></section>';
      const style = document.createElement('style');
      style.textContent = '#visibility-owner.inactive span { display: none; }';
      document.head.append(style);
      await previewApply('normal');
    });
    const countBeacons = () => runtime.locator('kokoda-finder-overlay .beacon').count();
    await runtime.waitForTimeout(250);
    assert.equal(await countBeacons(), 0, 'hidden alternate icon is not highlighted initially');
    for (let round = 0; round < 2; round += 1) {
      await runtime.locator('#visibility-owner').evaluate(element => { element.className = 'active'; });
      await runtime.waitForFunction(() => document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelectorAll('.beacon').length === 1);
      await runtime.locator('#visibility-owner').evaluate(element => { element.className = 'inactive'; });
      await runtime.waitForFunction(() => !document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelector('.beacon'));
    }
    const evidence = {
      createdAt: new Date().toISOString(), browser: browser.version(), headless: true, isolatedProfile: true,
      detectorSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'detector.js'))).digest('hex'),
      cases, liveValueReads, pageErrors, ancestorCssVisibilityCycles: 2
    };
    if (output) fs.writeFileSync(path.resolve(output), JSON.stringify(evidence, null, 2));
    for (const result of cases) {
      assert.equal(result.candidate, result.expect, `${result.id}: candidate`);
      assert.equal(result.normal, result.expect, `${result.id}: normal mode`);
      console.log(`PASS ${result.id}`);
    }
    assert.equal(liveValueReads, 0);
    assert.deepEqual(pageErrors, []);
    console.log(`${cases.length} detector DOM cases and 2 ancestor CSS visibility cycles passed; live input reads 0; page errors 0.`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
