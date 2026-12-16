import puppeteer from 'puppeteer-core';
const port = process.argv[2];
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 860 });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://localhost:${port}/index.html`, { waitUntil: 'load' });
await page.waitForFunction('!document.getElementById("loading")', { timeout: 90000 });
const r = await page.evaluate(() => {
  const g = window.__game; const out = [];
  const minDist = () => { let m = 99; for (const a of g.cars) for (const b of g.cars) if (a !== b) m = Math.min(m, Math.hypot(a.x - b.x, a.z - b.z)); return m; };
  let crossings = 0, prev = g.peds.map((p) => p.mode);
  // drive the taxi: forward + periodic steering
  for (let t = 0; t < 60; t++) {
    g.keys.up = true; g.keys.left = t % 10 === 7; 
    g.step(1 / 30, 30);
    g.peds.forEach((p, i) => { if (p.mode === 'cross' && prev[i] !== 'cross') crossings++; prev[i] = p.mode; });
    if (t % 10 === 9) out.push({ t, minCarDist: minDist().toFixed(2), stopped: g.cars.filter((c) => c.v < 0.2).length, avgV: (g.cars.reduce((a, c) => a + c.v, 0) / g.cars.length).toFixed(1), ghosts: g.cars.filter((c) => c.ghost > 0).length, crossings, waiting: g.peds.filter((p) => p.mode === 'wait').length, P: [g.P.x.toFixed(1), g.P.z.toFixed(1), g.P.vf.toFixed(1)], H: g.camState.H.toFixed(1) });
  }
  return out;
});
console.log(r.map((o) => JSON.stringify(o)).join('\n'));
await browser.close();
