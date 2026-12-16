import puppeteer from 'puppeteer-core';
const [port, x, z, H, out] = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 860 });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://localhost:${port}/index.html`, { waitUntil: 'load' });
await page.waitForFunction('!document.getElementById("loading")', { timeout: 90000 });
await page.evaluate((x, z, H) => { const g = window.__game; g.P.x = x + 3; g.P.z = z + 14; g.camState.x = x; g.camState.z = z; g.camState.H = H; g.camState.lock = true; }, +x, +z, +H);
await new Promise((r) => setTimeout(r, 8000));
await page.screenshot({ path: out });
await browser.close();
