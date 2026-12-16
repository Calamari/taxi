import puppeteer from 'puppeteer-core';
const port = process.argv[2], out = process.argv[3] || './shots/game';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 860 });
page.on('console', (m) => { if (m.type() !== 'log' || /warn|error/i.test(m.text())) console.log('[console]', m.type(), m.text()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://localhost:${port}/index.html`, { waitUntil: 'load' });
await page.waitForFunction('!document.getElementById("loading")', { timeout: 90000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(3000);
await page.screenshot({ path: `${out}-stopped.png` });
const t0 = Date.now(); let frames0 = await page.evaluate('window.__game.renderer.info.render.frame');
await page.evaluate(() => { window.__game.keys.up = true; });
await sleep(6000);
console.log('fps', ((await page.evaluate('window.__game.renderer.info.render.frame')) - frames0) / ((Date.now() - t0) / 1000));
console.log(await page.evaluate(() => JSON.stringify({ P: window.__game.P, H: window.__game.camState.H, calls: window.__game.renderer.info.render.calls, tris: window.__game.renderer.info.render.triangles })));
await page.screenshot({ path: `${out}-fast.png` });
// teleport high zoom for overview
await page.evaluate(() => { const g = window.__game; g.keys.up = false; g.P.vf = 0; g.P.x = 120; g.P.z = 120; g.camState.x = 120; g.camState.z = 120; g.camState.H = 130; });
await sleep(150);
await page.screenshot({ path: `${out}-overview.png` });
await browser.close();
