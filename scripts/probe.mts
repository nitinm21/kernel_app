// Smoke test: one Kernel browser, one page, snapshot + screenshot + telemetry, then cleanup.
import Kernel from '@onkernel/sdk';
import fs from 'node:fs';

const kernel = new Kernel();
const url = process.argv[2] ?? 'https://example.com';
const t0 = Date.now();
const el = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';

const browser = await kernel.browsers.create({
  timeout_seconds: 120,
  viewport: { width: 1280, height: 800 },
  telemetry: { browser: { network: { enabled: true }, page: { enabled: true } } },
});
console.log(el(), 'created', browser.session_id, 'headless=', browser.headless, 'stealth=', browser.stealth);
console.log('keys:', Object.keys(browser).join(', '));
try {
  const r = await kernel.browsers.playwright.execute(browser.session_id, {
    timeout_sec: 45,
    code: `
      const resp = await page.goto(${JSON.stringify(url)}, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const snap = await page.ariaSnapshot({ mode: 'ai' });
      return { status: resp ? resp.status() : null, url: page.url(), title: await page.title(), snap };
    `,
  });
  console.log(el(), 'execute success=', r.success, r.error ?? '');
  console.log(JSON.stringify(r.result, null, 1).slice(0, 1500));
  const shot = await kernel.browsers.computer.captureScreenshot(browser.session_id);
  const buf = Buffer.from(await shot.arrayBuffer());
  fs.mkdirSync('data/probe', { recursive: true });
  fs.writeFileSync('data/probe/shot.png', buf);
  console.log(el(), 'screenshot bytes', buf.length);
  try {
    const ev: any = await (kernel.browsers as any).telemetry.list?.(browser.session_id) ;
    console.log(el(), 'telemetry list ->', JSON.stringify(ev)?.slice(0, 600));
  } catch (e: any) { console.log('telemetry err', e?.status, e?.message?.slice(0, 300)); }
  console.log('telemetry methods:', Object.getOwnPropertyNames(Object.getPrototypeOf((kernel.browsers as any).telemetry)));
} finally {
  await kernel.browsers.deleteByID(browser.session_id);
  console.log(el(), 'deleted');
}
