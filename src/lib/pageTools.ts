// Code that runs inside the Kernel browser VM through the Playwright execution API.
// Each call is stateless, so one template does: act, wait for the page to settle, observe.

export type PageAction =
  | { type: "goto"; url: string }
  | { type: "fill"; ref: string; text: string }
  | { type: "click"; ref: string }
  | { type: "select"; ref: string; value: string }
  | { type: "press"; key: string }
  | { type: "wait"; seconds: number }
  | { type: "observe" }
  /** Scroll the element that proves the outcome into view, then capture the final evidence. */
  | { type: "evidence"; ref: string | null };

export interface Observation {
  url: string;
  title: string;
  snapshot: string;
  snapshotTruncated: boolean;
  text: string;
  actionError: string | null;
  navs: { url: string; status: number; server: string | null; mitigated: string | null }[];
  /** Background requests (XHR and fetch) seen during the step. Many registries load results this way. */
  xhrs: { method: string; url: string; status: number; bytes: number | null; challenge: boolean; kind: string }[];
  /** Text of the element the agent named as proof. Empty unless the action was "evidence". */
  evidenceText: string;
  cookies: string[];
  widgets: string[];
  markers: string[];
  shot: string | null; // base64 JPEG
  pageCount: number;
}

const SNAPSHOT_LIMIT = 22000;

export function buildStepCode(action: PageAction, opts: { screenshot: boolean }): string {
  return `
const P = ${JSON.stringify({ action, screenshot: opts.screenshot, limit: SNAPSHOT_LIMIT })};
// Results sometimes open in a new tab. Always work on the newest real tab.
const pick = () => {
  const all = context.pages().filter((p) => !p.isClosed());
  return all.length ? all[all.length - 1] : page;
};
let tp = pick();
const before = context.pages().length;
const navs = [];
const rawXhrs = [];
const onResp = (r) => {
  try {
    const req = r.request();
    if (req.isNavigationRequest() && req.frame().parentFrame() === null) {
      const h = r.headers();
      navs.push({ url: r.url().slice(0, 300), status: r.status(), server: h['server'] || null, mitigated: h['cf-mitigated'] || null });
    } else {
      const rt = req.resourceType();
      const data = rt === 'xhr' || rt === 'fetch';
      // A refused script or stylesheet often explains a form that does nothing.
      const asset = (rt === 'script' || rt === 'stylesheet') && r.status() >= 400;
      if ((data || asset) && rawXhrs.length < 60) rawXhrs.push({ method: req.method(), url: r.url().slice(0, 200), status: r.status(), kind: rt, r });
    }
  } catch (e) {}
};
tp.on('response', onResp);
let actionError = null;
const a = P.action;
try {
  if (a.type === 'goto') {
    await tp.goto(a.url, { waitUntil: 'domcontentloaded', timeout: 35000 });
  } else if (a.type === 'fill') {
    const l = tp.locator('aria-ref=' + a.ref);
    await l.click({ timeout: 6000 }).catch(() => {});
    await l.fill(a.text, { timeout: 8000 });
  } else if (a.type === 'click') {
    await tp.locator('aria-ref=' + a.ref).click({ timeout: 8000 });
  } else if (a.type === 'select') {
    const l = tp.locator('aria-ref=' + a.ref);
    try { await l.selectOption({ label: a.value }, { timeout: 6000 }); }
    catch (e) { await l.selectOption(a.value, { timeout: 6000 }); }
  } else if (a.type === 'press') {
    await tp.keyboard.press(a.key);
  } else if (a.type === 'wait') {
    await tp.waitForTimeout(Math.min(15, Math.max(1, a.seconds)) * 1000);
  }
} catch (e) {
  actionError = String((e && e.message) || e).split('\\n').slice(0, 3).join(' ').slice(0, 400);
}
// Let navigation and XHR results land before we look.
let evidenceText = '';
if (a.type === 'evidence' && a.ref) {
  try {
    const l = tp.locator('aria-ref=' + a.ref).first();
    try { await l.evaluate((el) => { el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -110); }, null, { timeout: 4000 }); }
    catch (e) { await l.scrollIntoViewIfNeeded({ timeout: 4000 }); }
    evidenceText = (await l.innerText({ timeout: 4000 })).replace(/\\n{3,}/g, '\\n\\n').slice(0, 1800);
  } catch (e) {}
  await tp.waitForTimeout(350);
}
if (a.type !== 'observe' && a.type !== 'wait' && a.type !== 'evidence') {
  await tp.waitForTimeout(600);
  if (context.pages().length > before) { tp = pick(); tp.on('response', onResp); }
  try { await tp.waitForLoadState('domcontentloaded', { timeout: 15000 }); } catch (e) {}
  try { await tp.waitForLoadState('networkidle', { timeout: 6000 }); } catch (e) {}
}
tp = pick();
// Keep the requests that matter: anything that failed, and form posts. Read small bodies to spot challenge pages.
const xhrs = [];
for (const x of rawXhrs) {
  const interesting = x.status >= 400 || x.method !== 'GET';
  if (!interesting || xhrs.length >= 8) continue;
  let bytes = null;
  let challenge = false;
  try {
    const body = await Promise.race([x.r.text(), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 1500))]);
    bytes = body.length;
    challenge = /TSPD_|bobcmn|Request Rejected|support ID|cf-chl|Just a moment|captcha-delivery|_Incapsula_Resource|awswaf|g-recaptcha|Pardon Our Interruption/i.test(body.slice(0, 20000));
  } catch (e) {}
  xhrs.push({ method: x.method, url: x.url, status: x.status, bytes, challenge, kind: x.kind });
}
let snapshot = '';
try { snapshot = await tp.ariaSnapshot({ mode: 'ai', timeout: 10000 }); }
catch (e) { snapshot = '(snapshot failed: ' + String((e && e.message) || e).slice(0, 200) + ')'; }
const snapshotTruncated = snapshot.length > P.limit;
if (snapshotTruncated) snapshot = snapshot.slice(0, P.limit) + '\\n... (truncated)';
let text = '';
let widgets = [];
let markers = [];
try {
  const info = await tp.evaluate(() => {
    const t = (document.body && document.body.innerText) || '';
    const srcs = Array.from(document.querySelectorAll('iframe, script')).map((n) => n.getAttribute('src') || '').join(' ');
    const html = document.documentElement ? document.documentElement.outerHTML.slice(0, 200000) : '';
    const widgets = [];
    if (/recaptcha/i.test(srcs) || document.querySelector('.g-recaptcha, [data-sitekey][class*="recaptcha"]')) widgets.push('recaptcha');
    if (/hcaptcha\\.com/i.test(srcs) || document.querySelector('.h-captcha')) widgets.push('hcaptcha');
    if (/challenges\\.cloudflare\\.com/i.test(srcs) || document.querySelector('.cf-turnstile')) widgets.push('turnstile');
    if (/arkoselabs|funcaptcha/i.test(srcs)) widgets.push('arkose');
    if (/captcha-delivery\\.com/i.test(srcs)) widgets.push('datadome');
    if (/px-captcha|perimeterx|px-cdn/i.test(srcs + html.slice(0, 50000))) widgets.push('perimeterx');
    if (document.querySelector('img[src*="captcha" i], input[name*="captcha" i], #captcha, .captcha')) widgets.push('custom_captcha');
    const markers = [];
    if (/Just a moment|cf-chl|challenge-platform|Attention Required/i.test(html)) markers.push('cloudflare_challenge');
    if (/Access Denied[\\s\\S]{0,400}Reference #|errors\\.edgesuite\\.net/i.test(html)) markers.push('akamai_denied');
    if (/_Incapsula_Resource|Incapsula incident|Request unsuccessful\\. Incapsula/i.test(html)) markers.push('imperva_block');
    if (/The requested URL was rejected\\. Please consult with your administrator/i.test(html)) markers.push('f5_rejected');
    if (/Request blocked|ERROR: The request could not be satisfied|Generated by cloudfront/i.test(html)) markers.push('cloudfront_block');
    if (/awswaf|aws-waf-token|captcha\\.awswaf/i.test(html)) markers.push('aws_waf');
    if (/Pardon Our Interruption|distil_r_captcha/i.test(html)) markers.push('distil_or_imperva_abp');
    if (/unusual traffic|automated (queries|requests|access)|are you a robot|verify you are (a )?human/i.test(t)) markers.push('robot_language');
    return { t: t.replace(/\\n{3,}/g, '\\n\\n').slice(0, 3500), widgets, markers };
  });
  text = info.t; widgets = info.widgets; markers = info.markers;
} catch (e) {}
let cookies = [];
try { cookies = Array.from(new Set((await context.cookies()).map((c) => c.name))).slice(0, 40); } catch (e) {}
let shot = null;
if (P.screenshot) {
  try { shot = (await tp.screenshot({ type: 'jpeg', quality: 55, timeout: 10000 })).toString('base64'); } catch (e) {}
}
let title = '';
try { title = await tp.title(); } catch (e) {}
return { url: tp.url(), title, snapshot, snapshotTruncated, text, evidenceText, actionError, navs, xhrs, cookies, widgets, markers, shot, pageCount: context.pages().length };
`;
}

/** Map cookie names, headers, and DOM markers to the bot-protection vendors they belong to. */
export function inferVendors(obs: Pick<Observation, "cookies" | "widgets" | "markers" | "navs">): string[] {
  const v = new Set<string>();
  const cookies = obs.cookies.join(" ");
  if (/__cf_bm|cf_clearance|__cfruid/.test(cookies) || obs.markers.includes("cloudflare_challenge")) v.add("Cloudflare");
  if (obs.navs.some((n) => /cloudflare/i.test(n.server ?? "") || n.mitigated)) v.add("Cloudflare");
  if (/_abck|ak_bmsc|bm_sz|bm_sv/.test(cookies) || obs.markers.includes("akamai_denied")) v.add("Akamai");
  if (/incap_ses|visid_incap|reese84|nlbi_/.test(cookies) || obs.markers.includes("imperva_block") || obs.markers.includes("distil_or_imperva_abp")) v.add("Imperva");
  if (/datadome/i.test(cookies) || obs.widgets.includes("datadome")) v.add("DataDome");
  if (/_px[0-9a-z]*|_pxvid|_pxhd/i.test(cookies) || obs.widgets.includes("perimeterx")) v.add("HUMAN");
  if (/aws-waf-token/.test(cookies) || obs.markers.includes("aws_waf")) v.add("AWS WAF");
  if (/\bTS[0-9a-f]{6,}\b|BIGipServer/.test(cookies) || obs.markers.includes("f5_rejected")) v.add("F5");
  if (obs.markers.includes("cloudfront_block")) v.add("CloudFront");
  if (obs.widgets.includes("recaptcha")) v.add("reCAPTCHA");
  if (obs.widgets.includes("hcaptcha")) v.add("hCaptcha");
  if (obs.widgets.includes("turnstile")) v.add("Turnstile");
  return Array.from(v);
}
