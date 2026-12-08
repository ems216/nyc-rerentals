// Fetches pages: plain HTTP for most sites, a headless browser for JS sites.
// One page load per site per run, plus a couple of retries if it fails.

export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 NYCReRentalsChecker/1.0' +
  (process.env.SITE_URL ? ` (+${process.env.SITE_URL})` : '');

const TIMEOUT_MS = 30_000;
const RETRY_DELAYS_MS = (process.env.RETRY_DELAYS_MS ?? '5000,20000').split(',').map(Number);

export class FetchError extends Error {
  constructor(message, { status = null, blocked = false, retry = true } = {}) {
    super(message);
    this.status = status;
    this.blocked = blocked;
    this.retry = retry;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run fn, retrying on failures that might be temporary. Returns {value, attempts}. */
export async function withRetries(fn, delays = RETRY_DELAYS_MS) {
  let attempt = 0;
  for (;;) {
    attempt++;
    try {
      return { value: await fn(attempt), attempts: attempt };
    } catch (err) {
      err.attempts = attempt;
      if (err.retry === false || attempt > delays.length) throw err;
      await sleep(delays[attempt - 1]);
    }
  }
}

export async function fetchPlain(url) {
  let res;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
  } catch (err) {
    const reason = err.name === 'TimeoutError' ? 'timed out' : err.cause?.code ?? err.message;
    throw new FetchError(`could not connect (${reason})`);
  }
  const html = await res.text().catch(() => '');
  if (!res.ok) {
    const blocked = res.status === 403 || res.status === 429 || (res.status === 503 && /cloudflare|captcha|challenge/i.test(html));
    throw new FetchError(`HTTP ${res.status}`, { status: res.status, blocked, retry: res.status !== 404 && res.status !== 410 });
  }
  return { html, finalUrl: res.url || url };
}

let browserPromise = null;

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = (async () => {
      const { chromium } = await import('playwright');
      return chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
    })();
  }
  return browserPromise;
}

export async function closeBrowser() {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    browserPromise = null;
    await b?.close();
  }
}

export async function fetchWithBrowser(url) {
  let browser;
  try {
    browser = await getBrowser();
  } catch (err) {
    browserPromise = null;
    throw new FetchError(`headless browser would not start (${err.message.split('\n')[0]})`, { retry: false });
  }
  const context = await browser.newContext({ userAgent: USER_AGENT, locale: 'en-US', viewport: { width: 1280, height: 2000 } });
  try {
    const page = await context.newPage();
    // Only the page and its scripts/data: skip images, fonts and video.
    await page.route('**/*', (route) => {
      const t = route.request().resourceType();
      return ['image', 'media', 'font'].includes(t) ? route.abort() : route.continue();
    });
    let res;
    try {
      res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    } catch (err) {
      throw new FetchError(`could not load page (${err.message.split('\n')[0]})`);
    }
    const status = res?.status() ?? 0;
    if (status >= 400) {
      throw new FetchError(`HTTP ${status}`, { status, blocked: status === 403 || status === 429, retry: status !== 404 && status !== 410 });
    }
    // Give the listings time to render.
    await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
    await page.waitForTimeout(2_000);
    return { html: await page.content(), finalUrl: page.url() };
  } finally {
    await context.close();
  }
}
