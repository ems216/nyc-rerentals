// Decides which parts of a page are new listings.
//
// Every block gets a fingerprint (its normalized text plus the heading it sits
// under). A block is new only if that fingerprint was never seen on this page
// before, so removals, reordering and re-posts never alert. Runs of new blocks
// next to each other are grouped into one listing.
import { createHash } from 'node:crypto';
import { normalize } from './extract.js';
import { tagListing } from './tags.js';

export function fingerprint(block) {
  const key = (block.section ? normalize(block.section) + '␟' : '') + (block.heading ? normalize(block.heading) + '␞' : '') + normalize(block.text);
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

// When this much of a page is new at once, it was almost surely redesigned or
// broken, not filled with 20+ fresh listings: remember it, but don't alert.
export const REDESIGN_MIN_NEW = 20;
export const REDESIGN_SHARE = 0.6;

/**
 * @param {{text: string, heading: string|null, isHeading: boolean, links: {text: string, url: string}[]}[]} blocks
 * @param {Set<string>|null} seen fingerprints already seen on this page, or null on the very first check
 * @returns {{fingerprints: string[], groups: {title: string|null, text: string, links: {text: string, url: string}[]}[], reason: 'baseline'|'redesign'|null, newBlocks: number}}
 */
export function findNew(blocks, seen) {
  const fps = blocks.map(fingerprint);
  const isNew = fps.map((fp, i) => seen !== null && !seen.has(fp) && fps.indexOf(fp) === i);
  const newBlocks = isNew.filter(Boolean).length;

  if (seen === null) return { fingerprints: fps, groups: [], reason: 'baseline', newBlocks };
  if (newBlocks >= REDESIGN_MIN_NEW && newBlocks / blocks.length >= REDESIGN_SHARE) {
    return { fingerprints: fps, groups: [], reason: 'redesign', newBlocks };
  }

  const groups = [];
  let cur = null;
  blocks.forEach((b, i) => {
    if (!isNew[i]) {
      cur = null;
      return;
    }
    // A new heading starts a new listing; so does a block under a different heading.
    if (!cur || b.isHeading || b.isRow || (b.heading !== cur.heading && !(cur.headingIsOwn && b.heading === cur.title))) {
      cur = { title: b.isHeading ? b.text : b.heading, heading: b.heading, headingIsOwn: b.isHeading, lines: [], links: [] };
      groups.push(cur);
    }
    if (!b.isHeading) cur.lines.push(b.text);
    cur.links.push(...b.links);
  });

  const out = groups
    .map((g) => {
      const seenUrls = new Set();
      return {
        title: g.title,
        text: g.lines.join('\n'),
        links: g.links.filter((l) => !seenUrls.has(l.url) && seenUrls.add(l.url)),
      };
    })
    // Lone scraps ("Apply", "3", "New!") are not listings.
    .filter((g) => (g.title ?? '').length + g.text.length >= 12 || g.links.length > 0);
  return { fingerprints: fps, groups: out, reason: null, newBlocks };
}

export function makeListing(source, group, foundAt) {
  const id = createHash('sha256')
    .update(`${source.id}␞${group.title ?? ''}␞${group.text}␞${foundAt}`)
    .digest('hex')
    .slice(0, 12);
  const listing = {
    id,
    source_id: source.id,
    source_name: source.name,
    source_url: source.url,
    found_at: foundAt,
    title: group.title ? group.title.slice(0, 300) : null,
    text: group.text.slice(0, 2000),
    links: group.links.slice(0, 10),
  };
  listing.tags = tagListing(`${listing.title ?? ''}\n${listing.text}`, source);
  return listing;
}
