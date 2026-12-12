'use strict';
// Real MV3 in an isolated headless profile with the default settings (LEVEL 3, amount 96).
// After the toolbar action, every animation in the extension's shadow roots must animate only
// properties that Chrome can run on the compositor, so the decoration does not force a main-thread
// paint on every frame. box-shadow, sizes, positions, margins, paddings, backgrounds, colours and
// borders are rejected. filter is accepted only without pixel-moving functions (blur, drop-shadow,
// url): Chrome composites hue-rotate() (checked with a trace for rainbow/spin in 2.5.0), not those.
// Also checks that the pulse glow element follows the LEVEL / quiet / approach / reduced-motion rules
// and that arrows alternate between blue and violet without shifting the phase.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(process.env.KOKODA_EXTENSION_PATH || path.join(__dirname, '..'));
const output = path.resolve(process.env.KOKODA_TEST_OUTPUT || path.join(root, 'screenshots', 'animation-compositing'));
fs.mkdirSync(output, { recursive: true });

const fixture = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Animation compositing</title>
<style>body{margin:0;font:16px sans-serif;background:#f4f1ea}
.popup{position:fixed;left:380px;top:240px;width:360px;height:220px;background:#fff;border-radius:12px;padding:24px;box-sizing:border-box}
.popup .close{position:absolute;right:10px;top:10px;width:26px;height:26px;padding:0}</style>
<p>Animation compositing fixture</p>
<div class="popup" role="dialog" aria-modal="true" aria-label="Notice"><button class="close" type="button" aria-label="Close">×</button><p>Notice</p></div></html>`;

// The glow sibling must not shift the colour or phase to the wrong arm.
const HEAD_ARMS = Array.from({ length: 8 }, (_, index) => ({
  color: index % 2 ? 'rgb(114, 66, 245)' : 'rgb(8, 105, 244)',
  stroke: 'rgb(255, 255, 255)',
  delay: index % 2 ? '-0.25s' : '0s',
  background: 'rgba(0, 0, 0, 0)'
}));
const COMPOSITED = new Set(['transform', 'scale', 'translate', 'rotate', 'opacity', 'filter']);
const PIXEL_MOVING_FILTER = /blur\(|drop-shadow\(|url\(/;

const report = { transport: 'real MV3; localhost fixture; default settings', checks: [], errors: [] };
const server = http.createServer((request, response) => { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(fixture); });
let context, profile;
(async () => {
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    profile = fs.mkdtempSync(path.join(output, 'test-profile-'));
    context = await chromium.launchPersistentContext(profile, {
      ...browserOptions(true), headless: true, ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging', '--disable-background-networking', '--no-first-run'],
      viewport: { width: 1200, height: 900 }
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: root });
    const page = context.pages()[0];
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => report.errors.push(error.message));

    async function triggerAction() {
      await page.bringToFront();
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }, { exclude: true }] });
      const target = targetInfos.find(t => t.url === page.url());
      await cdp.send('Extensions.triggerAction', { id, targetId: target.targetId });
    }
    async function setLevel(level) {
      const options = await context.newPage();
      await options.goto('chrome-extension://' + id + '/options.html');
      await options.waitForFunction(() => !document.querySelector('#enabled').disabled);
      await options.locator(`input[name=manualLevel][value="${level}"]`).check();
      await options.waitForFunction(() => !document.querySelector('#enabled').disabled);
      await options.close();
      await page.bringToFront();
    }
    async function load() {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.goto('http://127.0.0.1:' + server.address().port + '/');
      await page.mouse.move(5, 5);
      await page.locator('kokoda-finder-overlay .beacon[data-level="1"]').first().waitFor({ state: 'attached' });
    }
    // Every animation and transition in the extension's shadow roots (and the document), with the
    // properties its keyframes change and whether another animation changes the same property of
    // the same element (Chrome then keeps both on the main thread).
    const collect = () => page.evaluate(() => {
      const roots = ['kokoda-finder-overlay', 'kokoda-finder-chaos', 'kokoda-finder-ui']
        .map(tag => document.querySelector(tag)?.shadowRoot).filter(Boolean);
      const animations = new Set(document.getAnimations());
      for (const shadow of roots) for (const animation of shadow.getAnimations()) animations.add(animation);
      const byTarget = new Map();
      const list = [...animations].map(animation => {
        const effect = animation.effect;
        const properties = new Set();
        const filters = [];
        for (const keyframe of effect?.getKeyframes?.() || []) {
          for (const [property, value] of Object.entries(keyframe)) {
            if (['offset', 'computedOffset', 'easing', 'composite'].includes(property)) continue;
            properties.add(property);
            if (property === 'filter') filters.push(String(value));
          }
        }
        const item = {
          kind: animation.constructor.name,
          name: animation.animationName || animation.transitionProperty || '',
          target: effect?.target ? `${effect.target.localName}.${String(effect.target.className).replace(/ /g, '.')}` : '',
          playState: animation.playState,
          properties: [...properties],
          filters
        };
        if (effect?.target && animation.constructor.name === 'CSSAnimation') {
          if (!byTarget.has(effect.target)) byTarget.set(effect.target, []);
          byTarget.get(effect.target).push(item);
        }
        return item;
      });
      const shared = [];
      for (const items of byTarget.values()) {
        const seen = new Map();
        for (const item of items) for (const property of item.properties) {
          if (seen.has(property)) shared.push(`${item.target}: ${seen.get(property)} and ${item.name} both animate ${property}`);
          else seen.set(property, item.name);
        }
      }
      return { list, shared };
    });
    function assertComposited({ list, shared }, label, { checkShared = true } = {}) {
      for (const item of list) {
        for (const property of item.properties) {
          assert.ok(COMPOSITED.has(property), `${label}: ${item.kind} ${item.name} on ${item.target} animates non-composited ${property}`);
        }
        for (const value of item.filters) {
          assert.ok(!PIXEL_MOVING_FILTER.test(value), `${label}: ${item.name} on ${item.target} animates a pixel-moving filter ${value}`);
        }
      }
      if (checkShared) assert.deepEqual(shared, [], `${label}: animations sharing a property on one element`);
    }
    const overlay = (fn, arg) => page.evaluate(new Function('arg', `const shadow = document.querySelector('kokoda-finder-overlay')?.shadowRoot; return (${fn})(shadow, arg);`), arg);
    async function check(name, callback) {
      try { const detail = await callback(); report.checks.push({ name, pass: true, ...detail }); }
      catch (error) {
        report.checks.push({ name, pass: false, error: String(error.stack || error) });
        await page.screenshot({ path: path.join(output, name + '-failure.png') }).catch(() => {});
      }
    }

    await check('level3-default-press-animations-composited', async () => {
      await load();
      await triggerAction();
      await page.locator('kokoda-finder-overlay .beacon[data-level="3"]').first().waitFor({ state: 'attached' });
      await page.locator('kokoda-finder-chaos .headline-found').waitFor({ state: 'attached' });
      const samples = [];
      for (const wait of [0, 250, 1200, 2500]) {
        await page.waitForTimeout(wait);
        const result = await collect();
        assertComposited(result, `L3 +${wait}ms`);
        samples.push({ wait, animations: result.list.length, names: [...new Set(result.list.map(item => item.name))].sort() });
      }
      const first = samples[0].names;
      for (const name of ['pulse', 'glow', 'rainbow', 'thrust', 'shout', 'spin', 'twinkle', 'headline-in', 'headline-out', 'danmaku-cross']) {
        assert.ok(first.includes(name), `${name} running right after the press: ${first}`);
      }
      const ring = await overlay(shadow => {
        const beacon = shadow.querySelector('.beacon[data-level="3"]');
        const ring = beacon.querySelector('.ring'), glow = beacon.querySelector('.ring-glow');
        const names = element => element.getAnimations().map(animation => animation.animationName).sort();
        return { ring: names(ring), glow: names(glow), glowDisplay: getComputedStyle(glow).display,
          glowShadow: getComputedStyle(glow).boxShadow, ringShadow: getComputedStyle(ring).boxShadow, sibling: ring.nextElementSibling === glow };
      });
      assert.deepEqual(ring.ring, ['pulse', 'rainbow']);
      assert.deepEqual(ring.glow, ['glow', 'pulse', 'rainbow']);
      assert.equal(ring.glowDisplay, 'block');
      assert.equal(ring.sibling, true, 'glow is the sibling right after the ring, not a pseudo-element');
      assert.match(ring.glowShadow, /48px/, 'glow carries the larger shadow');
      assert.match(ring.ringShadow, /35px/, 'ring keeps its static base shadow');
      const headline = await page.locator('kokoda-finder-chaos .headline').evaluateAll(nodes => nodes.map(node => ({
        outer: node.getAnimations().map(animation => animation.animationName),
        inner: node.querySelector('.headline-text')?.getAnimations().map(animation => animation.animationName) || null,
        text: node.textContent
      })));
      for (const item of headline) {
        assert.ok(item.text.length > 0);
        assert.ok(!item.outer.includes('headline-in'), 'pop-in runs on the inner element');
      }
      return { samples, ring, headline };
    });

    await check('arrow-colours-and-phase-per-arm', async () => {
      const arms = await overlay(shadow => [...shadow.querySelector('.beacon[data-level="3"]').querySelectorAll('.arm')].map(arm => {
        const style = getComputedStyle(arm.querySelector('.arrow'));
        return { className: arm.className, color: style.color, stroke: style.webkitTextStrokeColor, delay: style.animationDelay, background: getComputedStyle(arm).backgroundColor };
      }));
      assert.equal(arms.length, 8);
      arms.forEach((arm, index) => {
        assert.equal(arm.className, `arm arm-${index}`);
        const { className, ...style } = arm;
        assert.deepEqual(style, HEAD_ARMS[index], `arm-${index} keeps its colour and phase`);
      });
      return { arms };
    });

    await check('approach-glow-follows-ring', async () => {
      const box = await page.locator('.popup .close').boundingBox();
      await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 20);
      await page.locator('kokoda-finder-overlay .beacon[data-aiming]').first().waitFor({ state: 'attached' });
      await page.waitForTimeout(60);
      assertComposited(await collect(), 'approach', { checkShared: false });
      await page.waitForTimeout(400);
      const timing = await overlay(shadow => {
        const beacon = shadow.querySelector('.beacon[data-aiming]');
        const style = element => { const s = getComputedStyle(beacon.querySelector(element)); return { duration: s.animationDuration, scale: s.scale, display: s.display }; };
        return { ring: style('.ring'), glow: style('.ring-glow') };
      });
      assert.equal(timing.glow.duration, timing.ring.duration, 'glow slows down with the ring');
      assert.match(timing.ring.duration, /2\.4s/);
      assert.equal(timing.glow.display, 'block');
      await page.mouse.move(5, 5);
      await page.waitForFunction(() => !document.querySelector('kokoda-finder-overlay')?.shadowRoot.querySelector('.beacon[data-aiming]'));
      return { timing };
    });

    await check('quiet-hides-glow-and-stops-beacon-animations', async () => {
      const quiet = page.locator('kokoda-finder-ui [data-action="quiet"]');
      await quiet.click();
      await page.locator('kokoda-finder-overlay[data-quiet]').waitFor({ state: 'attached' });
      await page.waitForTimeout(100);
      const state = await overlay(shadow => ({
        animations: shadow.getAnimations().length,
        glow: [...shadow.querySelectorAll('.ring-glow')].map(glow => getComputedStyle(glow).display),
        ring: getComputedStyle(shadow.querySelector('.ring')).animationName
      }));
      assert.equal(state.animations, 0);
      assert.ok(state.glow.length && state.glow.every(display => display === 'none'));
      assert.equal(state.ring, 'none');
      await quiet.click();
      await page.waitForFunction(() => !document.querySelector('kokoda-finder-overlay')?.hasAttribute('data-quiet'));
      return state;
    });

    await check('level2-arms-glow-and-compositing', async () => {
      await setLevel(2);
      await page.locator('kokoda-finder-overlay .beacon[data-level="2"]').first().waitFor({ state: 'attached' });
      await page.waitForTimeout(200);
      assertComposited(await collect(), 'L2');
      const state = await overlay(shadow => {
        const beacon = shadow.querySelector('.beacon[data-level="2"]');
        return {
          arms: [...beacon.querySelectorAll('.arm')].map(arm => ({ display: getComputedStyle(arm).display, color: getComputedStyle(arm.querySelector('.arrow')).color, delay: getComputedStyle(arm.querySelector('.arrow')).animationDelay })),
          glow: getComputedStyle(beacon.querySelector('.ring-glow')).display,
          glowAnimations: beacon.querySelector('.ring-glow').getAnimations().map(animation => animation.animationName).sort()
        };
      });
      state.arms.forEach((arm, index) => {
        assert.equal(arm.display, index % 2 ? 'none' : 'block', `LEVEL 2 shows arm-${index} as before`);
        if (!(index % 2)) assert.deepEqual({ color: arm.color, delay: arm.delay }, { color: HEAD_ARMS[index].color, delay: HEAD_ARMS[index].delay });
      });
      assert.equal(state.glow, 'block');
      assert.deepEqual(state.glowAnimations, ['glow', 'pulse', 'rainbow']);
      return state;
    });

    await check('level1-normal-mode-hides-glow', async () => {
      await triggerAction();
      await page.locator('kokoda-finder-ui .action-bar').waitFor({ state: 'detached' });
      await page.locator('kokoda-finder-overlay .beacon[data-level="1"]').first().waitFor({ state: 'attached' });
      const state = await overlay(shadow => ({
        animations: shadow.getAnimations().length,
        glow: [...shadow.querySelectorAll('.ring-glow')].map(glow => getComputedStyle(glow).display)
      }));
      assert.equal(state.animations, 0);
      assert.ok(state.glow.length && state.glow.every(display => display === 'none'));
      await setLevel(3);
      return state;
    });

    await check('reduced-motion-hides-glow-and-stops-animations', async () => {
      await load();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await triggerAction();
      await page.locator('kokoda-finder-overlay .beacon[data-level="3"]').first().waitFor({ state: 'attached' });
      await page.waitForTimeout(300);
      const state = await overlay(shadow => ({
        animations: shadow.getAnimations().length,
        glow: [...shadow.querySelectorAll('.ring-glow')].map(glow => getComputedStyle(glow).display)
      }));
      const chaos = await page.locator('kokoda-finder-chaos :is(.headline,.danmaku)').count();
      assert.equal(state.animations, 0);
      assert.ok(state.glow.length && state.glow.every(display => display === 'none'));
      assert.equal(chaos, 0);
      await triggerAction();
      return { ...state, chaos };
    });

    await check('off-removes-glow-with-decorations', async () => {
      await load();
      await triggerAction();
      await page.locator('kokoda-finder-overlay .beacon[data-level="3"] .ring-glow').first().waitFor({ state: 'attached' });
      await triggerAction();
      await page.locator('kokoda-finder-overlay .beacon[data-level="1"]').first().waitFor({ state: 'attached' });
      const left = await overlay(shadow => ({ level3: shadow.querySelectorAll('.beacon[data-level="3"]').length, beacons: shadow.querySelectorAll('.beacon').length, glows: shadow.querySelectorAll('.ring-glow').length }));
      assert.equal(left.level3, 0);
      assert.equal(left.glows, left.beacons, 'one glow per beacon, none left over');
      assert.equal(await page.locator('kokoda-finder-chaos').count(), 0);
      return left;
    });

    report.status = report.checks.length === 8 && report.checks.every(c => c.pass) && !report.errors.length ? 'passed' : 'failed';
  } catch (error) {
    report.status = 'failed'; report.errors.push(String(error.stack || error));
  } finally {
    await context?.close().catch(() => {});
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
    server.close();
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ status: report.status, checks: report.checks.map(c => c.pass ? `PASS ${c.name}` : `FAIL ${c.name}: ${c.error}`), errors: report.errors }, null, 2));
    if (report.status !== 'passed') process.exitCode = 1;
  }
})();
