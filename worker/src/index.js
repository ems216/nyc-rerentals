// Email backend (Cloudflare Worker + D1 + Resend).
//
//   POST /api/subscribe       {email}           sign up; sends a confirm email
//   GET  /api/confirm?t=...                     confirm (also "undo unsubscribe")
//   GET  /api/unsubscribe?t=...                 one-click unsubscribe from the email link
//   POST /api/unsubscribe?t=...                 RFC 8058 one-click (mail app's button)
//   POST /api/notify          Bearer secret     the hourly checker hands over new listings
//   GET  /api/health
import { alertEmail, confirmEmail, esc, page } from './emails.js';

const RESEND = 'https://api.resend.com';
const EMAILS_PER_BATCH = 100; // Resend's batch limit
const BATCHES_PER_CALL = 8; // stays well under Workers' per-request subrequest limit
const CONFIRM_RESEND_MINUTES = 10;

const now = () => new Date().toISOString();

function token() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function validEmail(s) {
  return typeof s === 'string' && s.length <= 254 && /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(s);
}

function cors(env, request) {
  const origin = request.headers.get('Origin');
  const allowed = new URL(env.SITE_URL).origin;
  return {
    'Access-Control-Allow-Origin': origin === allowed || env.ALLOW_ANY_ORIGIN === '1' ? origin ?? allowed : allowed,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const html = (body, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });

async function resend(env, path, payload, idempotencyKey) {
  const res = await fetch(`${RESEND}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Resend ${path} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

function safeEqual(a, b) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

async function readBody(request) {
  const type = request.headers.get('Content-Type') ?? '';
  if (type.includes('application/json')) return request.json().catch(() => ({}));
  if (type.includes('form')) return Object.fromEntries(await request.formData());
  return {};
}

async function subscribe(request, env, origin) {
  const body = await readBody(request);
  // Honeypot: real people never fill this hidden field.
  if (body.website) return json({ ok: true });
  const email = String(body.email ?? '').trim().toLowerCase();
  if (!validEmail(email)) return json({ ok: false, error: 'Please enter a valid email address.' }, 400);

  // The answer is the same whether or not the address is already on the list.
  const reply = json({ ok: true, message: 'Almost done: check your inbox and tap the link to confirm.' });
  let row = await env.DB.prepare('SELECT * FROM subscribers WHERE email = ?').bind(email).first();
  if (row?.status === 'active') return reply;
  if (row?.confirm_sent_at && Date.now() - Date.parse(row.confirm_sent_at) < CONFIRM_RESEND_MINUTES * 60_000) return reply;

  if (!row) {
    await env.DB.prepare('INSERT INTO subscribers (email, status, token, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING')
      .bind(email, 'pending', token(), now())
      .run();
    row = await env.DB.prepare('SELECT * FROM subscribers WHERE email = ?').bind(email).first();
  }
  await env.DB.prepare('UPDATE subscribers SET confirm_sent_at = ? WHERE id = ?').bind(now(), row.id).run();
  const msg = confirmEmail({ confirmUrl: `${origin}/api/confirm?t=${row.token}`, siteUrl: env.SITE_URL });
  await resend(env, '/emails', { from: env.MAIL_FROM, to: [email], ...msg });
  return reply;
}

async function confirm(url, env) {
  const t = url.searchParams.get('t') ?? '';
  const row = t && (await env.DB.prepare('SELECT id, status FROM subscribers WHERE token = ?').bind(t).first());
  if (!row) return html(page({ title: 'That link didn’t work', body: '<p>It may be old or cut off. Sign up again on the site and use the newest email.</p>', siteUrl: env.SITE_URL }), 404);
  if (row.status !== 'active') {
    await env.DB.prepare("UPDATE subscribers SET status = 'active', confirmed_at = ?, unsubscribed_at = NULL WHERE id = ?").bind(now(), row.id).run();
  }
  return html(page({ title: 'You’re signed up', body: '<p>We’ll email you when new affordable re-rentals are posted: at most once an hour, and only when something is new.</p>', siteUrl: env.SITE_URL }));
}

async function unsubscribe(request, url, env) {
  const t = url.searchParams.get('t') ?? '';
  const row = t && (await env.DB.prepare('SELECT id FROM subscribers WHERE token = ?').bind(t).first());
  if (row) await env.DB.prepare("UPDATE subscribers SET status = 'unsubscribed', unsubscribed_at = ? WHERE id = ?").bind(now(), row.id).run();
  if (request.method === 'POST') return new Response(row ? 'Unsubscribed' : 'Not found', { status: row ? 200 : 404 });
  if (!row) return html(page({ title: 'That link didn’t work', body: '<p>It may be cut off. If you keep getting emails, use the unsubscribe link in the newest one.</p>', siteUrl: env.SITE_URL }), 404);
  return html(
    page({
      title: 'You’re unsubscribed',
      body: `<p>You won’t get any more re-rental alerts.</p>
<form method="get" action="/api/confirm"><input type="hidden" name="t" value="${esc(t)}"><button type="submit">Oops, keep sending them</button></form>`,
      siteUrl: env.SITE_URL,
    }),
  );
}

async function notify(request, env, origin) {
  const auth = request.headers.get('Authorization') ?? '';
  if (!env.NOTIFY_SECRET || !safeEqual(auth, `Bearer ${env.NOTIFY_SECRET}`)) return json({ error: 'unauthorized' }, 401);
  const { batch_id: batchId, listings } = await request.json();
  if (!/^[a-f0-9]{8,64}$/.test(batchId ?? '') || !Array.isArray(listings) || listings.length === 0) return json({ error: 'bad request' }, 400);

  await env.DB.prepare('INSERT INTO sends (batch_id, created_at, listings) VALUES (?, ?, ?) ON CONFLICT(batch_id) DO NOTHING')
    .bind(batchId, now(), listings.length)
    .run();
  let send = await env.DB.prepare('SELECT * FROM sends WHERE batch_id = ?').bind(batchId).first();
  if (send.done_at) return json({ done: true, sent_this_call: 0, sent_total: send.sent });

  let sentThisCall = 0;
  for (let b = 0; b < BATCHES_PER_CALL; b++) {
    const { results: subs } = await env.DB.prepare("SELECT id, email, token FROM subscribers WHERE status = 'active' AND id > ? ORDER BY id LIMIT ?")
      .bind(send.cursor, EMAILS_PER_BATCH)
      .all();
    if (subs.length === 0) {
      await env.DB.prepare('UPDATE sends SET done_at = ? WHERE batch_id = ?').bind(now(), batchId).run();
      return json({ done: true, sent_this_call: sentThisCall, sent_total: send.sent });
    }
    const emails = subs.map((s) => {
      const unsubscribeUrl = `${origin}/api/unsubscribe?t=${s.token}`;
      return {
        from: env.MAIL_FROM,
        to: [s.email],
        ...alertEmail(listings, { siteUrl: env.SITE_URL, unsubscribeUrl }),
        headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      };
    });
    // Same key if this exact slice is retried, so Resend won't send it twice.
    await resend(env, '/emails/batch', emails, `${batchId}-${subs[0].id}-${subs.at(-1).id}`);
    const cursor = subs.at(-1).id;
    await env.DB.prepare('UPDATE sends SET cursor = ?, sent = sent + ? WHERE batch_id = ?').bind(cursor, subs.length, batchId).run();
    send = { ...send, cursor, sent: send.sent + subs.length };
    sentThisCall += subs.length;
    if (subs.length < EMAILS_PER_BATCH) {
      await env.DB.prepare('UPDATE sends SET done_at = ? WHERE batch_id = ?').bind(now(), batchId).run();
      return json({ done: true, sent_this_call: sentThisCall, sent_total: send.sent });
    }
    await new Promise((r) => setTimeout(r, 600)); // Resend allows ~2 requests a second
  }
  return json({ done: false, sent_this_call: sentThisCall, sent_total: send.sent });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = env.API_URL?.replace(/\/$/, '') ?? url.origin;
    const c = cors(env, request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: c });
    try {
      const route = `${request.method} ${url.pathname.replace(/\/$/, '')}`;
      if (route === 'POST /api/subscribe') {
        const r = await subscribe(request, env, origin);
        for (const [k, v] of Object.entries(c)) r.headers.set(k, v);
        return r;
      }
      if (route === 'GET /api/confirm') return await confirm(url, env);
      if (route === 'GET /api/unsubscribe' || route === 'POST /api/unsubscribe') return await unsubscribe(request, url, env);
      if (route === 'POST /api/notify') return await notify(request, env, origin);
      if (route === 'GET /api/health') return json({ ok: true });
      return json({ error: 'not found' }, 404);
    } catch (err) {
      console.error(err);
      return json({ ok: false, error: 'Something went wrong. Please try again in a minute.' }, 500, c);
    }
  },
};
