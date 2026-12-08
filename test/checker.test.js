import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractBlocks, looksBlocked, looksBroken } from '../src/extract.js';
import { findNew, makeListing, REDESIGN_MIN_NEW } from '../src/detect.js';
import { tagListing } from '../src/tags.js';
import { loadSources } from '../src/sources.js';

const fixture = (name) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const url = 'https://acme.example/rerentals';
const blocksOf = (html) => extractBlocks(html, { url }).blocks;
const seenFrom = (html) => new Set(findNew(blocksOf(html), null).fingerprints);

test('first check only learns the page', () => {
  const r = findNew(blocksOf(fixture('cards-v1.html')), null);
  assert.equal(r.reason, 'baseline');
  assert.equal(r.groups.length, 0);
});

test('finds only listings never seen; ignores removals and reordering', () => {
  const r = findNew(blocksOf(fixture('cards-v2.html')), seenFrom(fixture('cards-v1.html')));
  assert.deepEqual(
    r.groups.map((g) => g.title),
    ['400 West 150th Street, New York, NY 10031', 'Affordable Re-Rentals'],
  );
  assert.equal(r.groups[0].text, '2 Bedroom – $1,620/month\nIncome: $45,000 – $68,000');
  assert.equal(r.groups[0].links[0].url, 'https://acme.example/units/400-w-150');
  assert.equal(r.groups[1].text, '77 Bay St, Staten Island | Studio | $980');
});

test('re-posting a listing seen before does not alert', () => {
  const seen = seenFrom(fixture('cards-v1.html'));
  for (const fp of findNew(blocksOf(fixture('cards-v2.html')), seen).fingerprints) seen.add(fp);
  assert.equal(findNew(blocksOf(fixture('cards-v1.html')), seen).groups.length, 0);
});

test('"last updated", copyright, nav and header text never count', () => {
  const text = blocksOf(fixture('cards-v1.html')).map((b) => b.text).join('\n');
  assert.doesNotMatch(text, /Last updated|©|Site Header|About/);
});

test('same line under a different building is new', () => {
  const a = '<main><h3>1 Elm St</h3><p>1 Bedroom $1,500</p><h3>2 Oak St</h3><p>Studio $1,000</p></main>';
  const b = '<main><h3>1 Elm St</h3><p>1 Bedroom $1,500</p><h3>9 Pine St</h3><p>1 Bedroom $1,500</p></main>';
  const g = findNew(blocksOf(b), seenFrom(a)).groups;
  assert.equal(g.length, 1);
  assert.equal(g[0].title, '9 Pine St');
  assert.equal(g[0].text, '1 Bedroom $1,500');
});

test('a mostly rewritten page is re-learned without alerts', () => {
  const old = '<main>' + Array.from({ length: 5 }, (_, i) => `<p>Old unit ${i}</p>`).join('') + '</main>';
  const redesigned = '<main>' + Array.from({ length: REDESIGN_MIN_NEW + 5 }, (_, i) => `<p>Brand new layout block ${i}</p>`).join('') + '</main>';
  const r = findNew(blocksOf(redesigned), seenFrom(old));
  assert.equal(r.reason, 'redesign');
  assert.equal(r.groups.length, 0);
});

test('relative times do not make a block look new', () => {
  const a = '<main><p>123 Main St, 1BR, posted 2 hours ago</p></main>';
  const b = '<main><p>123 Main St, 1BR, posted 3 hours ago</p></main>';
  assert.equal(findNew(blocksOf(b), seenFrom(a)).groups.length, 0);
});

test('spots bot-check pages', () => {
  const html = '<html><title>Just a moment...</title><body><p>Just a moment...</p><p>Checking your browser</p></body></html>';
  assert.equal(looksBlocked(html, blocksOf(html)), true);
  assert.equal(looksBlocked(fixture('cards-v1.html'), blocksOf(fixture('cards-v1.html'))), false);
});

test('tags boroughs, sizes and rents', () => {
  assert.deepEqual(tagListing('400 W 150th St, New York, NY 10031. 2 Bedroom $1,620. Income $45,000'), { boroughs: ['Manhattan'], bedrooms: [2], rents: [1620] });
  assert.deepEqual(tagListing('Studio and 1BR units, $950 - $1,200', { borough: 'Bronx' }), { boroughs: ['Bronx'], bedrooms: [0, 1], rents: [950, 1200] });
  assert.deepEqual(tagListing('Senior building'), { boroughs: [], bedrooms: [], rents: [] });
});

test('listing ids are stable and records are complete', () => {
  const src = { id: 'acme', name: 'ACME', url, borough: null };
  const l = makeListing(src, { title: 'X', text: '1 BR Bronx', links: [] }, '2026-12-08T10:00:00.000Z');
  assert.equal(l.id, makeListing(src, { title: 'X', text: '1 BR Bronx', links: [] }, '2026-12-08T10:00:00.000Z').id);
  assert.deepEqual(l.tags.boroughs, ['Bronx']);
});

test('sources.yaml is valid', () => {
  const s = loadSources(new URL('../sources.yaml', import.meta.url).pathname);
  assert.ok(s.length >= 30);
  assert.ok(s.filter((x) => x.js).every((x) => x.url.startsWith('https://')));
});

test('empty and error states of listing widgets are never listings', () => {
  const ok = '<main><h1>Listings</h1><p>12 Elm St, 1 BR $1,400</p></main>';
  const empty = '<main><h1>Listings</h1><p>No results found</p><p>No units available at this time.</p></main>';
  assert.equal(findNew(blocksOf(empty), seenFrom(ok)).groups.length, 0);
  const broken = '<main><h1>Error Loading Listings</h1><p>Please try again later.</p></main>';
  assert.equal(looksBroken(broken), true);
  assert.equal(looksBroken(fixture('cards-v1.html')), false);
});

test('a building moving into the "current vacancies" section is new', () => {
  const card = (n) => `<div><h3>${n}</h3><p>Unit types: 1-Bedroom</p></div>`;
  const page = (open, full) => `<main><h1>Affordable</h1><div><h2>Current Vacancies</h2></div>${open.map(card).join('')}<div><h2>No Current Vacancies</h2></div>${full.map(card).join('')}</main>`;
  const before = page(['Atlantic'], ['Crossroads Plaza', 'OHM']);
  const after = page(['Atlantic', 'Crossroads Plaza'], ['OHM']);
  const g = findNew(blocksOf(after), seenFrom(before)).groups;
  assert.deepEqual(g.map((x) => x.title), ['Crossroads Plaza']);
  // Moving back out of vacancies is a removal there: no alert.
  const seen = seenFrom(before);
  for (const fp of findNew(blocksOf(after), seen).fingerprints) seen.add(fp);
  assert.equal(findNew(blocksOf(before), seen).groups.length, 0);
});
