import puppeteer from 'puppeteer-core';
const port = process.argv[2] || 8765;
const views = (process.argv[3] || 'overview,vehicles,people,hotel,houses,lots,street,signals,roofs,taxi').split(',');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
page.on('console', (m) => console.log('[console]', m.type(), m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('response', (r) => { if (r.status() >= 400) console.log('[http]', r.status(), r.url()); });
await page.goto(`http://localhost:${port}/models-preview.html`, { waitUntil: 'load' });
await page.waitForFunction('window.__ready === true', { timeout: 60000 });
console.log('tris', JSON.stringify(await page.evaluate('window.__tris')));
for (const v of views) {
  await page.evaluate((v) => window.setView(v), v);
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({ path: `./shots/models-${v}.png` });
  console.log('shot', v, await page.evaluate('window.__info()'));
}
await browser.close();
