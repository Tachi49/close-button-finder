'use strict';
const { chromium } = require('playwright');
// Defaults to Playwright's bundled Chromium. Overrides are useful for a local Chrome/Edge check.
function browserOptions(extension = false) {
  const executablePath = extension ? process.env.KOKODA_CHROME_PATH : process.env.KOKODA_BROWSER_PATH;
  return executablePath ? { executablePath } : { channel: 'chromium' };
}
module.exports = { chromium, browserOptions };
