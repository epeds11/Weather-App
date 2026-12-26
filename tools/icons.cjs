// Renders tools/icon.svg to the PNG sizes phones need. Android crops the maskable one to a circle, so it has its own spacing. Run: node tools/icons.cjs (needs Playwright)
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
(async () => {
  const read = (f) => readFileSync(join(__dirname, f), 'utf8');
  const b = await chromium.launch();
  for (const [name, size] of [['icon-192', 192], ['icon-512', 512], ['maskable-512', 512], ['maskable-335', 335], ['apple-touch-icon', 180]]) {
    const svg = read(name.startsWith('maskable') ? 'icon-round.svg' : 'icon.svg');
    const p = await b.newPage({ viewport: { width: size, height: size } });
    await p.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await p.screenshot({ path: join(__dirname, '..', 'public', 'icons', `${name}.png`) });
  }
  // Chrome jumps the picture up or down as an installed app opens, so what it shows then is just the background color.
  const p = await b.newPage({ viewport: { width: 1024, height: 1024 } });
  await p.setContent('<body style="background:#0b1424">');
  await p.screenshot({ path: join(__dirname, '..', 'public', 'icons', 'launch-1024.png') });
  await b.close();
})();
