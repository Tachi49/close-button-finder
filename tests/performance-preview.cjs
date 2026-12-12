// Measures bounded DOM use and browser main-thread/animation timing in the local production-code preview.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, browserOptions } = require('./browser.cjs');
const root = path.resolve(__dirname, '..');

function metric(metrics, name) {
  return metrics.metrics.find(item => item.name === name)?.value || 0;
}

(async () => {
  if (!fs.existsSync(path.join(__dirname, 'preview.html'))) throw new Error('Run capture-preview.cjs first.');
  const browser = await chromium.launch({
    ...browserOptions(),
    headless: true,
    args: ['--disable-background-networking', '--no-first-run']
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
    await page.route('http://**/*', route => route.abort());
    await page.route('https://**/*', route => route.abort());
    await page.goto(pathToFileURL(path.join(__dirname, 'preview.html')).href);
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');

    async function sample(name, mode, extra) {
      await page.evaluate(({ modeValue, settings }) => previewApply(modeValue, settings), { modeValue: mode, settings: extra });
      await page.waitForTimeout(1200);
      const before = await session.send('Performance.getMetrics');
      const started = Date.now();
      const frameIntervals = await page.evaluate(() => new Promise(resolve => {
        const values = [];
        let previous = 0;
        function frame(time) {
          if (previous) values.push(time - previous);
          previous = time;
          if (values.length >= 90) resolve(values); else requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      }));
      const elapsedMs = Date.now() - started;
      const after = await session.send('Performance.getMetrics');
      const sorted = [...frameIntervals].sort((a, b) => a - b);
      return {
        name,
        elapsedMs,
        commentNodes: await page.locator('kokoda-finder-chaos .danmaku').count(),
        chaosHosts: await page.locator('kokoda-finder-chaos').count(),
        renderedNodes: await page.evaluate(() => {
          const hosts = [...document.querySelectorAll('kokoda-finder-overlay,kokoda-finder-ui,kokoda-finder-chaos')];
          return document.querySelectorAll('*').length + hosts.reduce((sum, host) => sum + (host.shadowRoot?.querySelectorAll('*').length || 0), 0);
        }),
        mainThreadTaskPercent: Number((((metric(after, 'TaskDuration') - metric(before, 'TaskDuration')) / (elapsedMs / 1000)) * 100).toFixed(2)),
        averageFrameMs: Number((frameIntervals.reduce((sum, value) => sum + value, 0) / frameIntervals.length).toFixed(2)),
        p95FrameMs: Number(sorted[Math.floor(sorted.length * .95)].toFixed(2)),
        framesOver20ms: frameIntervals.filter(value => value > 20).length
      };
    }

    const results = [];
    results.push(await sample('normal-level-1', 'normal', {}));
    results.push(await sample('level-3-comments-off', 'highlight', { manualLevel: 3, commentsEnabled: false }));
    await page.evaluate(() => previewApply('normal'));
    results.push(await sample('level-3-medium-continuous', 'highlight', { manualLevel: 3, commentsEnabled: true, barrageDensity: 'medium', barrageMode: 'continuous' }));
    await page.evaluate(() => previewApply('normal'));
    results.push(await sample('level-3-festival-continuous', 'highlight', { manualLevel: 3, commentsEnabled: true, barrageDensity: 'festival', barrageMode: 'continuous' }));
    await page.evaluate(() => previewApply('normal'));
    await page.waitForTimeout(100);
    const cleanup = {
      chaosHosts: await page.locator('kokoda-finder-chaos').count(),
      comments: await page.locator('kokoda-finder-chaos .danmaku').count()
    };
    if (results[2].commentNodes > 96 || results[3].commentNodes > 180) throw new Error('Barrage DOM budget exceeded.');
    if (cleanup.chaosHosts || cleanup.comments) throw new Error('Performance run cleanup failed.');
    const report = { viewport: '1440x1080', sampleFrames: 90, results, cleanup };
    fs.writeFileSync(path.join(root, 'screenshots', 'performance.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
