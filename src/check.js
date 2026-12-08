#!/usr/bin/env node
// The hourly check: load each source page once, find listings never seen
// there before, save them to the feed and queue them for the email alert.
//
//   npm run check                                  check every source
//   npm run check -- --only clinton,afny           just these
//   npm run check -- --only clinton --dry-run --show-blocks
//                                                  see what the checker reads, save nothing
//   npm run check -- --only clinton --html page.html --dry-run
//                                                  use a saved copy of the page
import { appendFileSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadSources } from './sources.js';
import { extractBlocks, looksBlocked, looksBroken } from './extract.js';
import { findNew, makeListing } from './detect.js';
import { FetchError, closeBrowser, fetchPlain, fetchWithBrowser, withRetries } from './fetch.js';
import { readJson, readSeen, writeJson, writeSeen } from './store.js';

const { values: args } = parseArgs({
  options: {
    only: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'show-blocks': { type: 'boolean', default: false },
    html: { type: 'string' },
    sources: { type: 'string', default: 'sources.yaml' },
    concurrency: { type: 'string', default: '6' },
  },
});

const MAX_LISTINGS_KEPT = 5000;

async function checkSource(source, prev, now) {
  const base = { checked_at: now, last_ok_at: prev?.last_ok_at ?? null, last_new_at: prev?.last_new_at ?? null, failures: 0, error: null, notice: null };
  if (source.manual) return { status: { ...base, state: 'manual' }, listings: [] };

  let page;
  try {
    const r = await withRetries(async () => {
      const got = args.html
        ? { html: readFileSync(args.html, 'utf8'), finalUrl: source.url }
        : source.js
          ? await fetchWithBrowser(source.url)
          : await fetchPlain(source.url);
      const extracted = extractBlocks(got.html, { url: got.finalUrl, root: source.root, ignore: source.ignore });
      if (looksBlocked(got.html, extracted.blocks)) throw new FetchError('the site showed a bot check instead of the page', { blocked: true });
      if (looksBroken(got.html)) throw new FetchError('the page loaded but its listings failed to load');
      if (extracted.blocks.length === 0) throw new FetchError('the page had no readable text');
      return extracted;
    });
    page = r.value;
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    return {
      status: {
        ...base,
        state: err.blocked ? 'blocked' : 'down',
        failures: (prev?.failures ?? 0) + 1,
        down_since: prev?.state === 'down' || prev?.state === 'blocked' ? (prev.down_since ?? now) : now,
        error: `${err.message} (tried ${err.attempts ?? 1}×)`,
        blocks: prev?.blocks ?? null,
      },
      listings: [],
    };
  }

  if (args['show-blocks']) {
    console.log(`\n── ${source.id}: ${page.blocks.length} blocks ──`);
    for (const b of page.blocks) {
      const where = b.isHeading ? '#' : b.heading ? `  [${b.heading.slice(0, 30)}]` : ' ';
      console.log(`${where} ${b.text.replace(/\n/g, ' ⏎ ').slice(0, 160)}${b.links.length ? `  (${b.links.length} link${b.links.length > 1 ? 's' : ''})` : ''}`);
    }
  }

  const seen = readSeen(source.id);
  const result = findNew(page.blocks, seen);
  const listings = result.groups.map((g) => makeListing(source, g, now));

  let notice = null;
  if (result.reason === 'baseline') notice = 'First check: saved what is on the page now. Alerts start with the next new listing.';
  if (result.reason === 'redesign') notice = `Most of the page changed at once (${result.newBlocks} new blocks), so it was re-learned without alerts. Worth a look by hand.`;
  if (prev?.blocks >= 10 && page.blocks.length < prev.blocks * 0.2) notice = `The page has much less on it than usual (${page.blocks.length} blocks, was ${prev.blocks}).`;

  if (!args['dry-run']) writeSeen(source.id, new Set([...(seen ?? []), ...result.fingerprints]));
  return {
    status: { ...base, state: 'ok', last_ok_at: now, last_new_at: listings.length ? now : base.last_new_at, blocks: page.blocks.length, notice },
    listings,
  };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function main() {
  let sources = loadSources(args.sources);
  if (args.only) {
    const want = new Set(args.only.split(','));
    const unknown = [...want].filter((id) => !sources.some((s) => s.id === id));
    if (unknown.length) throw new Error(`unknown source id: ${unknown.join(', ')}`);
    sources = sources.filter((s) => want.has(s.id));
  }
  if (args.html && sources.length !== 1) throw new Error('--html needs exactly one --only source');

  const now = new Date().toISOString();
  const status = readJson('status.json', { sources: {} });
  const started = Date.now();

  let results;
  try {
    results = await mapLimit(sources, Number(args.concurrency), async (s) => {
      const r = await checkSource(s, status.sources[s.id], now);
      const n = r.listings.length;
      console.log(`${s.id.padEnd(22)} ${r.status.state.padEnd(8)} ${n ? `${n} new` : ''}${r.status.error ? r.status.error : ''}${r.status.notice ? `  · ${r.status.notice}` : ''}`);
      return r;
    });
  } finally {
    await closeBrowser();
  }

  const fresh = results.flatMap((r) => r.listings);
  for (const l of fresh) console.log(`\n★ ${l.source_name}: ${l.title ?? ''}\n  ${l.text.replace(/\n/g, '\n  ').slice(0, 600)}`);

  if (args['dry-run']) {
    console.log(`\n(dry run: nothing saved) ${fresh.length} new listing(s)`);
    return;
  }

  // Sources removed from sources.yaml drop off the status page.
  const all = loadSources(args.sources);
  const nextStatus = { generated_at: now, run_seconds: Math.round((Date.now() - started) / 1000), sources: {} };
  for (const s of all) {
    const i = sources.findIndex((x) => x.id === s.id);
    const st = i >= 0 ? results[i].status : status.sources[s.id];
    if (st) nextStatus.sources[s.id] = { ...st, name: s.name, url: s.url, note: s.note };
  }
  writeJson('status.json', nextStatus);

  if (fresh.length) {
    const listings = readJson('listings.json', []);
    writeJson('listings.json', [...fresh, ...listings].slice(0, MAX_LISTINGS_KEPT));
    const outbox = readJson('outbox.json', { listings: [] });
    outbox.listings.push(...fresh);
    writeJson('outbox.json', outbox);
  }

  const summary = `${fresh.length} new listing(s); ${results.filter((r) => r.status.state === 'ok').length}/${results.length} sources checked OK`;
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = sources.map((s, i) => `| ${s.name} | ${results[i].status.state} | ${results[i].listings.length || ''} | ${(results[i].status.error ?? results[i].status.notice ?? '').replace(/\|/g, '/')} |`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${summary}\n\n| Source | State | New | Note |\n|---|---|---|---|\n${rows.join('\n')}\n`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
