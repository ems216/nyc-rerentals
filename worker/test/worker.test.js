// Runs the Worker against a real SQLite database (Node's built-in) standing in
// for D1, with Resend replaced by a recorder.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { alertEmail } from '../src/emails.js';

function d1(db) {
  const stmt = (sql, params = []) => ({
    bind: (...p) => stmt(sql, p),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => db.prepare(sql).run(...params),
  });
  return { prepare: (sql) => stmt(sql) };
}

let env, sent, raw;
const realFetch = globalThis.fetch;
beforeEach(() => {
  raw = new DatabaseSync(':memory:');
  raw.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  env = { DB: d1(raw), SITE_URL: 'https://site.example', MAIL_FROM: 'Alerts <a@x.example>', RESEND_API_KEY: 'k', NOTIFY_SECRET: 's3cret' };
  sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body), key: init.headers['Idempotency-Key'] });
    return new Response('{"id":"x"}', { status: 200 });
  };
});
process.on('exit', () => (globalThis.fetch = realFetch));

const call = (method, path, { body, headers = {} } = {}) =>
  worker.fetch(
    new Request(`https://api.example${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: 'https://site.example', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
  );

const listing = { id: 'abc', source_id: 's', source_name: 'Clinton Management', source_url: 'https://c.example/aff', found_at: new Date().toISOString(), title: '12 Main St <b>', text: '1 BR $1,200', links: [], tags: { boroughs: ['Bronx'], bedrooms: [1], rents: [1200] } };

test('sign up, confirm, alert, unsubscribe', async () => {
  let r = await call('POST', '/api/subscribe', { body: { email: 'Pat@Example.com' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://site.example');
  assert.equal(sent.length, 1);
  const confirmLink = sent[0].body.text.match(/https:\/\/api\.example\/api\/confirm\?t=\S+/)[0];

  // Not confirmed yet: no alert.
  r = await call('POST', '/api/notify', { body: { batch_id: 'aaaaaaaa', listings: [listing] }, headers: { Authorization: 'Bearer s3cret' } });
  assert.deepEqual(await r.json(), { done: true, sent_this_call: 0, sent_total: 0 });

  r = await worker.fetch(new Request(confirmLink), env);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /signed up/);

  sent = [];
  r = await call('POST', '/api/notify', { body: { batch_id: 'bbbbbbbb', listings: [listing] }, headers: { Authorization: 'Bearer s3cret' } });
  assert.equal((await r.json()).sent_total, 1);
  const email = sent[0].body[0];
  assert.deepEqual(email.to, ['pat@example.com']);
  assert.match(email.subject, /1 new re-rental: Clinton Management/);
  assert.match(email.html, /12 Main St &lt;b&gt;/);
  assert.equal(email.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');

  // The same batch again (a retried run) emails nobody.
  sent = [];
  r = await call('POST', '/api/notify', { body: { batch_id: 'bbbbbbbb', listings: [listing] }, headers: { Authorization: 'Bearer s3cret' } });
  assert.equal((await r.json()).done, true);
  assert.equal(sent.length, 0);

  const unsub = email.headers['List-Unsubscribe'].slice(1, -1);
  r = await worker.fetch(new Request(unsub), env);
  assert.match(await r.text(), /unsubscribed/);
  assert.equal(raw.prepare('SELECT status FROM subscribers').get().status, 'unsubscribed');

  sent = [];
  r = await call('POST', '/api/notify', { body: { batch_id: 'cccccccc', listings: [listing] }, headers: { Authorization: 'Bearer s3cret' } });
  assert.equal(sent.length, 0);
});

test('one-click unsubscribe via POST', async () => {
  raw.prepare("INSERT INTO subscribers (email, status, token, created_at) VALUES ('a@b.co', 'active', 'tok', 'x')").run();
  const r = await worker.fetch(new Request('https://api.example/api/unsubscribe?t=tok', { method: 'POST', body: 'List-Unsubscribe=One-Click' }), env);
  assert.equal(r.status, 200);
  assert.equal(raw.prepare('SELECT status FROM subscribers').get().status, 'unsubscribed');
});

test('rejects bad input and wrong secret', async () => {
  assert.equal((await call('POST', '/api/subscribe', { body: { email: 'nope' } })).status, 400);
  assert.equal((await call('POST', '/api/notify', { body: { batch_id: 'aaaaaaaa', listings: [listing] }, headers: { Authorization: 'Bearer wrong' } })).status, 401);
  // Honeypot filled: pretend success, send nothing.
  assert.equal((await call('POST', '/api/subscribe', { body: { email: 'bot@x.co', website: 'spam' } })).status, 200);
  assert.equal(sent.length, 0);
});

test('signing up twice quickly sends one confirm email', async () => {
  await call('POST', '/api/subscribe', { body: { email: 'a@b.co' } });
  await call('POST', '/api/subscribe', { body: { email: 'a@b.co' } });
  assert.equal(sent.length, 1);
});

test('large lists are sent in batches across calls, resuming where they stopped', async () => {
  const ins = raw.prepare("INSERT INTO subscribers (email, status, token, created_at) VALUES (?, 'active', ?, 'x')");
  for (let i = 0; i < 950; i++) ins.run(`p${i}@x.co`, `t${i}`);
  let r = await call('POST', '/api/notify', { body: { batch_id: 'dddddddd', listings: [listing] }, headers: { Authorization: 'Bearer s3cret' } });
  let b = await r.json();
  assert.equal(b.done, false);
  assert.equal(b.sent_total, 800);
  r = await call('POST', '/api/notify', { body: { batch_id: 'dddddddd', listings: [listing] }, headers: { Authorization: 'Bearer s3cret' } });
  b = await r.json();
  assert.equal(b.done, true);
  assert.equal(b.sent_total, 950);
  const all = sent.flatMap((s) => s.body.map((e) => e.to[0]));
  assert.equal(new Set(all).size, 950);
});

test('alert email caps long lists', () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ ...listing, id: String(i) }));
  const e = alertEmail(many, { siteUrl: 'https://s', unsubscribeUrl: 'https://u' });
  assert.match(e.text, /and 5 more/);
  assert.match(e.subject, /45 new re-rentals/);
});
