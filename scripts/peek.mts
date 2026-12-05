// Read scroll position and focus of a live Kernel session. Usage: peek.mts <sessionId>
import Kernel from '@onkernel/sdk';
const k = new Kernel();
const r = await k.browsers.playwright.execute(process.argv[2], {
  timeout_sec: 15,
  code: `const p = context.pages().at(-1); return await p.evaluate(() => ({ scrollY: Math.round(window.scrollY), active: document.activeElement ? document.activeElement.tagName + '#' + (document.activeElement.id || '') : null, url: location.href }));`,
});
console.log(JSON.stringify(r.success ? r.result : r.error));
