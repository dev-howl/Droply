// Exercise the public browser app in Chrome with an isolated browser profile.
// Never reuse a real user's credentials or log tokens, IDs, or signaling frames.
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    page.on('pageerror', () => console.error('Browser JavaScript execution error'));
    page.on('requestfailed', req => {
      const url = new URL(req.url());
      console.error('Request failed:', url.origin + url.pathname, req.failure()?.errorText);
    });
    page.on('response', res => {
      const url = new URL(res.url());
      if (url.pathname === '/auth/register') console.log('Registration HTTP:', res.status());
    });
    await page.goto(process.env.DROPLY_WEB_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => !!window.DroplyWebNetwork && !!window.DroplyWebStore, { timeout: 30000 });
    // Registration follows the normal browser protocol using a disposable CI identity.
    // Do not print the profile, token, or device code.
    await page.evaluate(async () => {
      await window.DroplyWebStore.saveProfile({ name: 'Connection check' });
      window.DroplyWebNetwork.sendSignal({ t: 'hello' });
    });
    const deadline = Date.now() + 150000;
    let previous = '';
    while (Date.now() < deadline) {
      const status = await page.evaluate(async () => {
        const { state, stage, failure } = await window.DroplyWebNetwork.access();
        return { state, stage, failure };
      });
      const label = JSON.stringify(status);
      if (label !== previous) { console.log('Chrome connection:', label); previous = label; }
      if (status.state === 'connected') { console.log('Chrome live authentication passed.'); return; }
      if (['locked', 'enrollment-required'].includes(status.state)) throw Error('Chrome identity/authentication failed: ' + label);
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    throw Error('Chrome live connection timed out: ' + previous);
  } finally { await browser.close(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
