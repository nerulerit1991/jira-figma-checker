// Security checks that can only be verified with Playwright. Every test opens the ticket's own page URL
// (baseURL = TEST_BASE_URL) and inspects only what that page renders or requests — never the whole site.
// No test sends a write to the server: writes are blocked, mocks happen in the browser, and probe files are in memory.
import { test, expect } from '@playwright/test';

const settle = async (page) => { await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {}); };
const site = (url) => new URL(url).hostname.split('.').slice(-2).join('.');
const sameSite = (a, b) => { try { return site(a) === site(b); } catch { return false; } };
const localHost = (url) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
const isApi = (request, pageUrl) => ['fetch', 'xhr'].includes(request.resourceType()) && sameSite(request.url(), pageUrl);
const anonContext = (browser) => browser.newContext({ storageState: { cookies: [], origins: [] } });
const blockWrites = (page) => page.route('**/*', (route) =>
  ['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.request().method().toUpperCase())
    ? route.fulfill({ status: 503, body: 'Blocked by the security test.' })
    : route.continue());

/** Lengths of every array of records (objects) in a JSON body. */
const recordLengths = (value, out = []) => {
  if (Array.isArray(value)) {
    if (value.length && value.every((v) => v && typeof v === 'object' && !Array.isArray(v))) out.push(value.length);
    value.forEach((v) => recordLengths(v, out));
  } else if (value && typeof value === 'object') Object.values(value).forEach((v) => recordLengths(v, out));
  return out;
};

// Patterns of keys that must never reach the browser. Publishable keys meant for it (Stripe pk_, Google AIza…) are not listed.
const secretPatterns = [
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g],
  ['Stripe secret key', /\b(?:sk|rk)_live_[0-9a-zA-Z]{20,}\b/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ['OpenAI / Anthropic key', /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b/g],
  ['Google OAuth client secret', /\bGOCSPX-[A-Za-z0-9_-]{28}\b/g],
];
const tokenPatterns = [
  ...secretPatterns,
  ['bearer JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g],
  ['session token', /\b(?:session|access|refresh|auth)[_-]?token[\"']?\s*[:=]\s*[\"'][A-Za-z0-9._-]{16,}[\"']/gi],
];
const mask = (value) => `${value.slice(0, 6)}… (${value.length} chars)`;
const sensitiveValue = /\b(?:password|passwd|card[_-]?number|cvv|ssn|secret[_-]?key|private[_-]?key)\b\s*[:=]?\s*\S{4,}/i;
const sensitiveQuery = /(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|card[_-]?number|cvv|ssn)=([^&#]+)/i;
const emailInUrl = /[A-Z0-9._%+-]+%40[A-Z0-9.-]+\.[A-Z]{2,}|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const phoneInUrl = /tel:|%2B?\d{10,}/i;
const safeUrl = (url) => { try { const u = new URL(url); return `${u.origin}${u.pathname}${u.search.replace(sensitiveQuery, (m) => `${m.split('=')[0]}=***`)}`; } catch { return url; } };
const browserStorage = (page) => page.evaluate(() => {
  const out = [];
  for (const [where, store] of [['localStorage', localStorage], ['sessionStorage', sessionStorage]]) {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      out.push({ where, key, value: String(store.getItem(key) || '').slice(0, 500) });
    }
  }
  return out;
});

// ---- Checks that always run ----

test('[S01] cross-site scripting (XSS) protection', async ({ page, baseURL }) => {
  const marker = `sec${Date.now()}xss`;
  const payload = `<img src=x onerror="window.__secXss='${marker}'">`;
  const dialogs = [];
  page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss(); });
  await page.goto(`${baseURL}${baseURL.includes('?') ? '&' : '?'}sec_probe=${encodeURIComponent(payload)}`);
  await settle(page);
  const executed = await page.evaluate((m) => window.__secXss === m
    || Boolean(document.querySelector(`[onerror*="${m}"]`)), marker);
  expect(executed, 'the reflected marker must not execute or create an element').toBe(false);
  expect(dialogs, 'the reflected marker must not open a dialog').toEqual([]);

  await blockWrites(page);
  const field = page.locator('input[type="text"]:visible:enabled, textarea:visible:enabled, input:not([type]):visible:enabled').first();
  if (await field.count()) {
    await field.fill(payload);
    await field.blur();
    await page.waitForTimeout(200);
    const injected = await page.evaluate((m) => window.__secXss === m
      || Boolean(document.querySelector(`[onerror*="${m}"]`)), marker);
    expect(injected, 'a text field must escape a script-like marker').toBe(false);
  }
});

test('[S04] HTTPS/TLS enforcement', async ({ page, baseURL }) => {
  test.skip(localHost(baseURL), 'Not applicable: local development page');
  expect(new URL(baseURL).protocol, 'the ticket page must load over HTTPS').toBe('https:');
  const downgraded = [];
  page.on('request', (r) => { if (/^http:/i.test(r.url()) && sameSite(r.url(), baseURL)) downgraded.push(safeUrl(r.url())); });
  await page.goto(baseURL);
  await settle(page);
  expect(downgraded, 'same-site requests must not be downgraded to HTTP').toEqual([]);
});

test('[S07] sensitive data not exposed in URLs', async ({ page, baseURL }) => {
  const urls = new Set();
  page.on('request', (r) => urls.add(r.url()));
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) urls.add(f.url()); });
  await page.goto(baseURL);
  await settle(page);
  urls.add(page.url());
  const leaked = [...urls].filter((u) => { try { return sensitiveQuery.test(new URL(u).search); } catch { return false; } });
  expect(leaked.map(safeUrl), 'sensitive values in the ticket page URLs').toEqual([]);
});

test('[S09] unnecessary sensitive data storage prevention', async ({ page, context, baseURL }) => {
  await page.goto(baseURL);
  await settle(page);
  const stored = await browserStorage(page);
  const tokenKeys = stored.map((x) => x.key).filter((k) =>
    /(?:^|_)(?:auth|access|refresh|bearer)?_?tokens?(?:|_)|api[_-]?key|^secret/i.test(k) && !/public|publishable/i.test(k));
  expect(tokenKeys, 'long-lived tokens or keys in browser storage').toEqual([]);
  const cookies = await context.cookies();
  const session = cookies.filter((c) => /(?:session|sid|auth|token|jwt)/i.test(c.name));
  const insecure = session.filter((c) => !c.httpOnly || (baseURL.startsWith('https:') && !c.secure));
  expect(insecure.map((c) => `${c.name} (httpOnly=${c.httpOnly}, secure=${c.secure})`),
    'session cookies must be HttpOnly and Secure on HTTPS').toEqual([]);
});

test('[S19] unauthorized access to restricted pages or APIs prevented', async ({ page, browser, baseURL }) => {
  const anon = await anonContext(browser);
  try {
    const p = await anon.newPage();
    const leaked = [];
    p.on('response', async (r) => {
      const req = r.request();
      if (!isApi(req, baseURL) || r.status() >= 300) return;
      const body = await r.json().catch(() => undefined);
      if (recordLengths(body).some((n) => n > 0)) leaked.push(safeUrl(r.url()));
    });
    const res = await p.goto(baseURL);
    await settle(p);
    const loginShown = (await p.locator('input[type="password"]:visible').count()) > 0;
    const denied = [401, 403].includes(res?.status() ?? 0)
      || new URL(p.url()).pathname !== new URL(baseURL).pathname
      || loginShown;
    if (!denied) test.skip(true, 'Not applicable: the ticket page is public, so it has no restricted content to test.');
    expect(leaked, 'the anonymous page must not load private records').toEqual([]);
    expect(denied, 'a restricted page must redirect, show login or deny access without a session').toBe(true);
  } finally {
    await anon.close();
  }
});

// ---- If-applicable checks ----

test('[S02] CSRF protection', async ({ page, context, baseURL }) => {
  await page.goto(baseURL);
  await settle(page);
  const forms = page.locator('form[method="post" i]:visible');
  if (!(await forms.count())) test.skip(true, 'Not applicable: the ticket page has no write form');
  const form = forms.first();
  const submit = form.locator('button[type="submit"], input[type="submit"]').first();
  if (!(await submit.count()) || !(await submit.isVisible()) || !(await submit.isEnabled()))
    test.skip(true, 'Not applicable: the write form has no usable submit button');

  // Intercept the real submit: the request is blocked, but its token is observable before it leaves the browser.
  const writes = [];
  await page.route('**/*', async (route) => {
    const r = route.request();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method().toUpperCase())) {
      writes.push({ headers: r.headers(), body: r.postData() || '' });
      return route.fulfill({ status: 503, body: 'Blocked by the security test.' });
    }
    return route.continue();
  });
  await submit.click({ noWaitAfter: true, timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(300);
  test.skip(!writes.length, 'Not applicable: the form did not send a write request when submitted');
  const tokenInRequest = writes.some((w) =>
    Object.entries(w.headers).some(([k, v]) => /csrf|xsrf|anti.forgery/i.test(k) && String(v).trim())
    || /csrf|xsrf|_token/i.test(w.body));
  const cookieToken = (await context.cookies()).some((c) => /(?:^|_)(?:csrf|xsrf)/i.test(c.name));
  expect(tokenInRequest || cookieToken, 'the write request should carry an anti-CSRF token').toBe(true);
});

test('[S03] insecure file upload protection', async ({ page, baseURL }) => {
  await page.goto(baseURL);
  await settle(page);
  const input = page.locator('input[type="file"]:visible:enabled').first();
  if (!(await input.count())) test.skip(true, 'Not applicable: no file input on the ticket page');
  const accept = (await input.getAttribute('accept') || '').trim();
  expect(accept, 'a file input should restrict accepted types').toBeTruthy();

  const probe = '<script>probe<\/script>';
  const writes = [];
  await page.route('**/*', async (route) => {
    const r = route.request();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method().toUpperCase())) {
      writes.push({ headers: r.headers(), body: r.postData() || '' });
      return route.fulfill({ status: 503, body: 'Blocked by the security test.' });
    }
    return route.continue();
  });
  await input.setInputFiles({ name: 'probe.html', mimeType: 'text/html', buffer: Buffer.from(probe) });
  const form = input.locator('xpath=ancestor::form');
  const submit = form.locator('button[type="submit"], input[type="submit"]').first();
  if (await submit.count() && await submit.isVisible() && await submit.isEnabled())
    await submit.click({ noWaitAfter: true, timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(200);
  const sentBadFile = writes.some((w) => /probe\.html|text\/html/i.test(`${w.body} ${JSON.stringify(w.headers)}`));
  expect(sentBadFile, 'a disallowed file must not be sent to the server').toBe(false);
  const kept = await input.evaluate((el) => [...(el.files || [])].map((f) => f.name));
  const errorShown = await page.getByText(/not allowed|invalid file|unsupported|only .*files/i).locator('visible=true').count();
  expect(kept.length === 0 || errorShown > 0, 'a disallowed file type must be rejected locally').toBe(true);
});

test('[S05] sensitive information encryption at rest (browser part)', async ({ page, baseURL }) => {
  await page.goto(baseURL);
  await settle(page);
  const stored = await browserStorage(page);
  test.skip(!stored.length, 'Not applicable: the ticket page stores nothing in the browser');
  const plain = stored.filter((x) => sensitiveValue.test(`${x.key} ${x.value}`) || /\b\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}\b/.test(x.value));
  expect(plain.map((x) => `${x.where}:${x.key}`), 'plaintext sensitive data in browser storage').toEqual([]);
});

test('[S06] secure password handling', async ({ page, baseURL }) => {
  await page.goto(baseURL);
  await settle(page);
  const pw = page.locator('input[type="password"]:visible').first();
  if (!(await pw.count())) test.skip(true, 'Not applicable: no password field on the ticket page');
  expect(await pw.getAttribute('type'), 'password fields must be masked').toBe('password');
  const marker = `pwprobe${Date.now()}`;
  await blockWrites(page);
  await pw.fill(marker);
  const echoed = await page.evaluate((m) => document.body.innerText.includes(m)
    || document.body.innerHTML.includes(`value="${m}"`), marker);
  expect(echoed, 'a typed password must not be echoed into the page').toBe(false);
});

test('[S08] personal information protection', async ({ page, baseURL }) => {
  const thirdPartyLeaks = [];
  page.on('request', (r) => {
    if (sameSite(r.url(), baseURL)) return;
    if (emailInUrl.test(r.url()) || phoneInUrl.test(r.url())) thirdPartyLeaks.push(safeUrl(r.url()));
  });
  await page.goto(baseURL);
  await settle(page);
  const personal = page.locator('input[type="email"]:visible, input[type="tel"]:visible, input[name*="email" i]:visible, input[name*="phone" i]:visible');
  test.skip(!(await personal.count()), 'Not applicable: the ticket page collects no personal information');
  await page.reload();
  await settle(page);
  expect(thirdPartyLeaks, 'personal information sent to a third-party host').toEqual([]);
});

test('[S10] data masking', async ({ page, baseURL }) => {
  await page.goto(baseURL);
  await settle(page);
  const text = await page.locator('body').innerText();
  const cards = text.match(/\b(?:\d{4}[ -]){3}\d{4}\b/g) || [];
  const ids = text.match(/\b\d{3}-\d{2}-\d{4}\b/g) || [];
  expect([...cards, ...ids], 'full card or ID numbers must be masked on the page').toEqual([]);
});

test('[S11] API authentication', async ({ page, baseURL }) => {
  test.skip(!process.env.STORAGE_STATE, 'Not applicable: this page runs without a login session');
  const calls = [];
  page.on('request', (r) => { if (isApi(r, baseURL)) calls.push({ url: r.url(), headers: r.headers() }); });
  await page.goto(baseURL);
  await settle(page);
  test.skip(!calls.length, 'Not applicable: the ticket page makes no API requests');
  const unauth = calls.filter((c) => !c.headers.authorization && !c.headers.cookie);
  expect(unauth.map((c) => safeUrl(c.url)), 'API requests should carry a session cookie or Authorization header').toEqual([]);
});

test('[S12] API authorization', async ({ page, browser, baseURL }) => {
  test.skip(!process.env.STORAGE_STATE, 'Not applicable: this page runs without a login session');
  const apiGets = new Set();
  page.on('request', (r) => { if (isApi(r, baseURL) && r.method() === 'GET') apiGets.add(r.url()); });
  await page.goto(baseURL);
  await settle(page);
  test.skip(!apiGets.size, 'Not applicable: the ticket page makes no API GET requests');
  const anon = await anonContext(browser);
  try {
    const p = await anon.newPage();
    const leaked = [];
    p.on('response', async (r) => {
      if (!apiGets.has(r.url()) || r.status() >= 300) return;
      const body = await r.json().catch(() => undefined);
      if (recordLengths(body).some((n) => n > 0)) leaked.push(safeUrl(r.url()));
    });
    await p.goto(baseURL);
    await settle(p);
    expect(leaked, 'anonymous API calls must not return records').toEqual([]);
  } finally {
    await anon.close();
  }
});

test('[S13] secure storage of API keys and tokens', async ({ page, context, baseURL }) => {
  await page.goto(baseURL);
  await settle(page);
  const stored = await browserStorage(page);
  const cookies = await context.cookies();
  const sources = [...stored, ...cookies.map((c) => ({ key: c.name, value: c.value }))];
  test.skip(!sources.length, 'Not applicable: the ticket page stores nothing in the browser');
  const found = new Set();
  for (const source of sources) {
    for (const [kind, pattern] of tokenPatterns) {
      for (const m of String(source.value).matchAll(pattern)) found.add(`${kind} in ${source.key}: ${mask(m[0])}`);
    }
  }
  expect([...found].slice(0, 10), 'long-lived tokens or secret keys in browser storage').toEqual([]);
});

test('[S14] API keys not exposed in frontend code', async ({ page, baseURL }) => {
  const sources = [];
  page.on('response', (res) => {
    const type = res.request().resourceType();
    if (type === 'script' || (['document', 'fetch', 'xhr'].includes(type) && sameSite(res.url(), baseURL))) {
      sources.push(res.text().then((text) => text.slice(0, 2_000_000)).catch(() => ''));
    }
  });
  await page.goto(baseURL);
  await settle(page);
  sources.push(Promise.resolve(await page.content()));
  const texts = await Promise.all(sources);
  const found = new Set();
  for (const text of texts) {
    for (const [kind, pattern] of secretPatterns) {
      for (const m of text.matchAll(pattern)) found.add(`${kind}: ${mask(m[0])}`);
    }
  }
  expect([...found].slice(0, 10), 'secret keys in the page scripts or HTML').toEqual([]);
});

test('[S15] API input validation', async ({ page, baseURL }) => {
  await page.goto(baseURL);
  await settle(page);
  const field = page.locator('input[type="text"]:visible:enabled, textarea:visible:enabled').first();
  if (!(await field.count())) test.skip(true, 'Not applicable: no editable text field on the ticket page');
  await blockWrites(page);
  const huge = 'a'.repeat(5000);
  await field.fill(huge);
  await field.blur();
  await page.waitForTimeout(200);
  const value = await field.inputValue();
  const flagged = await field.evaluate((el) => !el.checkValidity()
    || el.getAttribute('aria-invalid') === 'true' || (el.maxLength > 0 && el.value.length <= el.maxLength));
  expect(value.length < huge.length || flagged, 'an oversized value should be capped or rejected locally').toBe(true);
});

test('[S16] sensitive information not exposed in API responses', async ({ page, baseURL }) => {
  const bodies = [];
  page.on('response', async (r) => {
    const req = r.request();
    if (!isApi(req, baseURL) || !(r.headers()['content-type'] || '').includes('json')) return;
    bodies.push(r.json().then((body) => ({ url: r.url(), body })).catch(() => null));
  });
  await page.goto(baseURL);
  await settle(page);
  const parsed = (await Promise.all(bodies)).filter(Boolean);
  test.skip(!parsed.length, 'Not applicable: the ticket page loads no JSON API data');
  const found = [];
  const walk = (value, path) => {
    if (Array.isArray(value)) return value.slice(0, 20).forEach((v, i) => walk(v, `${path}[${i}]`));
    if (!value || typeof value !== 'object') return;
    for (const [k, v] of Object.entries(value)) {
      if (/^(?:password|passwd|secret|api[_-]?key|card[_-]?number|cvv|ssn)$/i.test(k) && typeof v === 'string' && v.length > 3) found.push(`${path}.${k}`);
      walk(v, `${path}.${k}`);
    }
  };
  for (const b of parsed) walk(b.body, new URL(b.url).pathname);
  expect(found.slice(0, 10), 'sensitive fields in the page API responses').toEqual([]);
});

test('[S17] deprecated APIs disabled', async ({ page, baseURL }) => {
  const scripts = [];
  page.on('response', (res) => {
    if (res.request().resourceType() === 'script' && sameSite(res.url(), baseURL)) {
      scripts.push(res.text().then((text) => ({ url: res.url(), text: text.slice(0, 2_000_000) })).catch(() => null));
    }
  });
  await page.goto(baseURL);
  await settle(page);
  const parsed = (await Promise.all(scripts)).filter(Boolean);
  test.skip(!parsed.length, 'Not applicable: no same-site scripts on the ticket page');
  const legacy = [];
  for (const s of parsed) {
    const path = new URL(s.url).pathname;
    if (/\bdocument\.write\s*\(/.test(s.text)) legacy.push(`document.write in ${path}`);
    if (/\beval\s*\(/.test(s.text)) legacy.push(`eval in ${path}`);
  }
  expect(legacy.slice(0, 10), 'legacy browser APIs in the page scripts').toEqual([]);
});

test('[S18] proper CORS configuration', async ({ page, baseURL }) => {
  const crossOrigin = new Set();
  const bad = [];
  const consoleErrors = [];
  page.on('request', (r) => {
    if (['fetch', 'xhr'].includes(r.resourceType()) && !sameSite(r.url(), baseURL)) crossOrigin.add(r.url());
  });
  page.on('response', (res) => {
    const allow = (res.headers()['access-control-allow-origin'] || '').trim();
    if (!allow || sameSite(res.url(), baseURL)) return;
    const req = res.request();
    if (allow === '*' && (req.headers().cookie || req.headers().authorization)) bad.push(safeUrl(res.url()));
  });
  page.on('console', (m) => {
    if (m.type() === 'error' && /CORS|Access-Control-Allow-Origin/i.test(m.text())) consoleErrors.push(m.text().slice(0, 160));
  });
  await page.goto(baseURL);
  await settle(page);
  test.skip(!crossOrigin.size && !consoleErrors.length, 'Not applicable: the ticket page makes no cross-origin requests');
  expect(bad, 'wildcard CORS with credentials').toEqual([]);
  expect(consoleErrors, 'CORS errors').toEqual([]);
});

test('[S20] authorization checks on API endpoints', async ({ page, browser, baseURL }) => {
  test.skip(!process.env.STORAGE_STATE, 'Not applicable: this page runs without a login session');
  const endpoints = new Set();
  page.on('request', (r) => { if (isApi(r, baseURL)) endpoints.add(new URL(r.url()).pathname); });
  await page.goto(baseURL);
  await settle(page);
  test.skip(!endpoints.size, 'Not applicable: the ticket page calls no API endpoints');
  const anon = await anonContext(browser);
  try {
    const p = await anon.newPage();
    const leaked = [];
    p.on('response', async (r) => {
      if (!endpoints.has(new URL(r.url()).pathname) || r.status() >= 300) return;
      const body = await r.json().catch(() => undefined);
      if (recordLengths(body).some((n) => n > 0)) leaked.push(safeUrl(r.url()));
    });
    await p.goto(baseURL);
    await settle(p);
    expect(leaked, 'API endpoints must not return records without a session').toEqual([]);
  } finally {
    await anon.close();
  }
});
