// Renders tools/icon.svg to the PNG sizes phones need. Run: node tools/icons.cjs (needs Playwright)
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
(async () => {
  const svg = readFileSync(join(__dirname, 'icon.svg'), 'utf8');
  const b = await chromium.launch();
  for (const [name, size] of [['icon-192', 192], ['icon-512', 512], ['maskable-512', 512], ['apple-touch-icon', 180]]) {
    const p = await b.newPage({ viewport: { width: size, height: size } });
    await p.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await p.screenshot({ path: join(__dirname, '..', 'public', 'icons', `${name}.png`) });
  }
  await b.close();
})();
