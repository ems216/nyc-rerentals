#!/usr/bin/env node
// Sends the listings waiting in outbox.json to the email backend, which emails
// every confirmed subscriber once. The outbox is emptied only when the backend
// says the whole send is done, so a failed run is retried next hour; the batch
// id makes sure nobody gets the same alert twice.
import { createHash } from 'node:crypto';
import { readJson, writeJson } from './store.js';

const API_BASE = process.env.API_BASE?.replace(/\/$/, '');
const SECRET = process.env.NOTIFY_SECRET;
const MAX_AGE_HOURS = 48;

async function main() {
  const outbox = readJson('outbox.json', { listings: [] });
  const cutoff = Date.now() - MAX_AGE_HOURS * 3600_000;
  const listings = outbox.listings.filter((l) => Date.parse(l.found_at) >= cutoff);
  if (listings.length < outbox.listings.length) console.log(`Dropping ${outbox.listings.length - listings.length} listing(s) older than ${MAX_AGE_HOURS}h from the email queue.`);

  if (listings.length === 0) {
    if (outbox.listings.length) writeJson('outbox.json', { listings: [] });
    console.log('Nothing new to email.');
    return;
  }
  if (!API_BASE || !SECRET) {
    console.log(`Email not set up (API_BASE / NOTIFY_SECRET missing): ${listings.length} listing(s) not emailed.`);
    writeJson('outbox.json', { listings: [] });
    return;
  }

  const batchId = createHash('sha256').update(listings.map((l) => l.id).sort().join(',')).digest('hex').slice(0, 24);
  // Each call sends to a slice of the subscribers; keep calling until done.
  for (let call = 1; call <= 200; call++) {
    const res = await fetch(`${API_BASE}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
      body: JSON.stringify({ batch_id: batchId, listings }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`notify failed: HTTP ${res.status} ${body.error ?? ''}`.trim());
    console.log(`notify call ${call}: sent to ${body.sent_this_call ?? 0} subscriber(s), ${body.sent_total ?? 0} so far${body.done ? ', done' : ''}`);
    if (body.done) {
      writeJson('outbox.json', { listings: [] });
      return;
    }
  }
  throw new Error('notify did not finish after 200 calls; will resume next run');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
