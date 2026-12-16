// Optional asset refresh, independent of packaging. Render the settings mark
// in isolation without loading options.js or writing any browser preferences.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { chromium, browserOptions } = require('../tests/browser.cjs');

(async () => {
  const root = path.resolve(__dirname, '..');
  const markup = fs.readFileSync(path.join(root, 'options.html'), 'utf8');
  const mark = markup.match(/<svg class="app-icon"[\s\S]*?<\/svg>/)?.[0];
  if (!mark) throw new Error('Missing settings mark');
  const browser = await chromium.launch({ ...browserOptions(), headless: true });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1, colorScheme: 'light' });
    await page.setContent('<!doctype html><meta charset="utf-8">' + mark);
    await page.addStyleTag({ path: path.join(root, 'options.css') });
    await page.addStyleTag({ content: `
      /* Match the specificity of the settings page canvas in options.css. */
      :root, body { background: transparent; margin: 0; padding: 0; width: 100%; }
      .app-icon { display: block; width: 100vw; height: 100vh; box-shadow: none; }
      @media (max-width: 20px) {
        .app-icon path:first-child { stroke-width: 3px; }
        .app-icon path:last-child { stroke-width: 5px; }
      }
    ` });
    for (const size of [16, 32, 48, 128]) {
      await page.setViewportSize({ width: size, height: size });
      const file = path.join(root, 'screenshots', 'icons', 'icon' + size + '.png');
      await page.screenshot({ path: file, omitBackground: true });
      console.log('Rendered ' + path.basename(file));
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
