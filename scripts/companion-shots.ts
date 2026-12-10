// Screenshots of the companion cat preview (packages/web/companion-preview.html): the cat at 72 and 120 px on the
// light and dark sidebar, one PNG per preview query. Playwright's Chromium (channel 'chromium': some endpoint-protection
// tools block the headless shell), headless, at 1×, with WebGL through SwiftShader.
//
//   node scripts/companion-shots.ts <out dir> [query ...] [--wait=ms] [--no-webgl] [--feed]
//   node scripts/companion-shots.ts test-results/companion state=working state=alert "state=asleep&reduced=1"
//
// Each query is the preview's (see src/companion/preview.tsx). --wait is how long to let the clip play before the
// shot (default 2500 ms, so once-clips reach their held pose).
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const args = process.argv.slice(2);
const waitArg = args.find(a => a.startsWith('--wait='));
const wait = waitArg ? Number(waitArg.slice('--wait='.length)) : 2_500;
const [outArg, ...queries] = args.filter(a => !a.startsWith('--'));
const out = resolve(outArg ?? 'test-results/companion');
if (queries.length === 0) queries.push('state=working', 'state=alert', 'state=asleep');
mkdirSync(out, { recursive: true });

const PORT = 5296;
const server = await createServer({ root: resolve('packages/web'), server: { port: PORT, strictPort: true }, logLevel: 'warn' });
await server.listen();
// --no-webgl: WebGL switched off, to see the fallback.
const browser = await chromium.launch({
  channel: 'chromium',
  args: args.includes('--no-webgl')
    ? ['--disable-webgl', '--disable-3d-apis']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 1 });
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log(`  [page ${m.type()}] ${m.text()}`); });
  page.on('pageerror', e => console.log(`  [page error] ${e.message}`));
  for (const query of queries) {
    await page.goto(`http://localhost:${PORT}/companion-preview.html?${query}`);
    await page.waitForFunction(
      "document.querySelectorAll('[data-companion-ready]').length === 4 || !!document.querySelector('.companion-unavailable')",
      null, { timeout: 90_000 },
    );
    await page.waitForTimeout(wait);
    const file = join(out, `${query.replace(/[^a-z0-9]+/gi, '-')}.png`);
    await page.locator('#preview').screenshot({ path: file });
    const first = page.locator('.companion').first();
    const clip = await first.getAttribute('data-clip');
    const fallback = await page.locator('.companion-unavailable').count();
    console.log(`${file}  data-clip=${clip}${fallback ? '  (fallback shown)' : ''}`);
    if (args.includes('--feed')) {
      // Feed the first cat and record its clips: Eat, then Happy, then back to the state's clip.
      await first.getByRole('button', { name: 'Give a treat' }).click();
      const seen: string[] = [];
      for (let i = 0; i < 24; i++) {
        const c = await first.getAttribute('data-clip');
        const disabled = await first.getByRole('button', { name: 'Give a treat' }).isDisabled();
        const entry = `${c}${disabled ? ' (button disabled)' : ''}`;
        if (seen.at(-1) !== entry) seen.push(entry);
        await page.waitForTimeout(500);
      }
      console.log(`  after Give a treat: ${seen.join(' → ')}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
