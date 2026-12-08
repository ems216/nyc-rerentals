// Turns a listings page into an ordered list of text blocks.
//
// A block is a run of text between block-level boundaries (a paragraph, a
// heading, a list item, a table row...). Each block remembers the heading it
// sits under, so the same "1 bedroom $1,850" line under two different
// building names counts as two different things.
import * as cheerio from 'cheerio';

const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'caption', 'center', 'dd', 'details', 'dialog',
  'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th',
  'thead', 'tr', 'ul',
]);
const HEADING = /^h[1-6]$/;
// Never content. (Not <form>: ASP.NET sites wrap the whole page in one.)
const DROP = 'script, style, noscript, template, svg, canvas, iframe, object, embed, select, textarea, input, button, nav, [role=navigation], link, meta';

// Lines that change on their own and are never a listing.
const GLOBAL_IGNORE = [
  /©|\(c\)\s*\d{4}|copyright|all rights reserved/i,
  /^(last )?(updated|modified)\b/i,
  /cookies?\b.*\b(accept|consent|use)|privacy policy|terms of (use|service)/i,
  /^(skip to (main )?content|menu|search|close|home|back to top|loading\.*|share|print)$/i,
  /^(follow us|subscribe|sign up for our newsletter)/i,
  // Empty or error states of listing widgets: never a listing, and they come and go.
  /^(sorry,? )?(there are )?no (results|listings|units|vacancies|apartments|properties)( (were )?found| available| at this time| right now)*[.!]?$/i,
  /^(error loading|failed to load|unable to load|could not load)\b.{0,60}$/i,
  /^please try again( later)?[.!]?$/i,
];

// The page loaded, but its listings widget failed: count it as down, not as content.
const BROKEN_WIDGET = /\b(error loading listings|failed to load listings|unable to load listings|could not load listings)\b/i;

export function looksBroken(html) {
  return BROKEN_WIDGET.test(html.replace(/<script[\s\S]*?<\/script>/gi, ''));
}

const BLOCKED_PAGE = /(just a moment\.\.\.|verify you are (a )?human|attention required|access denied|checking your browser|enable javascript and cookies to continue|are you a robot|request unsuccessful\. incapsula|cf-browser-verification|captcha)/i;

export function collapse(s) {
  return s.replace(/[ ​-‍﻿]/g, ' ').replace(/[ \t\r\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
}

/** Normalized form used for fingerprints: case, spacing, quotes and relative times don't matter. */
export function normalize(s) {
  return collapse(s)
    .toLowerCase()
    .replace(/[‘’‛`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, '-')
    .replace(/\b\d+\s+(seconds?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?)\s+ago\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function absUrl(href, base) {
  if (!href) return null;
  href = href.trim();
  if (/^(javascript:|#|mailto:$|tel:$)/i.test(href)) return null;
  try {
    const u = new URL(href, base);
    if (!/^(https?|mailto|tel):$/.test(u.protocol)) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** Does this page look like a bot wall rather than the real page? */
export function looksBlocked(html, blocks) {
  const text = blocks.map((b) => b.text).join('\n');
  return text.length < 1500 && BLOCKED_PAGE.test(text + ' ' + html.slice(0, 5000));
}

/**
 * @param {string} html
 * @param {{url: string, root?: string|null, ignore?: RegExp[]}} opts
 * @returns {{blocks: {text: string, heading: string|null, isHeading: boolean, links: {text: string, url: string}[]}[], title: string}}
 */
export function extractBlocks(html, { url, root = null, ignore = [] }) {
  const $ = cheerio.load(html);
  const title = collapse($('title').first().text());
  // A <base href> changes how relative links resolve.
  const base = absUrl($('base[href]').attr('href'), url) ?? url;

  $(DROP).remove();
  // Site-wide header/footer, but not the ones inside an article or card.
  $('header, footer, [role=banner], [role=contentinfo]').each((_, el) => {
    if ($(el).parents('article, main, [role=main]').length === 0) $(el).remove();
  });

  let $root = root ? $(root).first() : null;
  if (root && (!$root || $root.length === 0)) throw new Error(`root selector ${JSON.stringify(root)} matched nothing`);
  if (!$root) {
    const main = $('main, [role=main]').first();
    $root = main.length && collapse(main.text()).length > 200 ? main : $('body');
    if (!$root.length) $root = $.root();
  }

  const blocks = [];
  let heading = null;
  let headingLevel = 1;
  let buf = '';
  let links = [];

  const headingStack = [];
  const outline = []; // outline[2] = latest <h2> text, etc.
  const flush = (tag, node) => {
    const text = collapse(buf);
    buf = '';
    const myLinks = links;
    links = [];
    // Links with no text yet (a card wrapped in <a>) carry over to the next block.
    if (!text) {
      links = myLinks;
      return;
    }
    if (text && [...GLOBAL_IGNORE, ...ignore].some((re) => re.test(text))) return;
    if (!/[a-z0-9]/i.test(text)) return;
    const isHeading = HEADING.test(tag ?? '');
    // Only headings above the one this block sits under (or above itself, for a heading).
    const level = isHeading ? Number(tag[1]) : heading ? headingLevel : 1;
    // The page's outline above this block ("Current Vacancies" > ...), so a
    // building that moves into a new section counts as new there.
    const section = outline.slice(1, level).filter(Boolean).join(' > ') || null;
    blocks.push({ text, heading: isHeading ? null : heading, section, isHeading, isRow: tag === 'tr', links: dedupeLinks(myLinks) });
    if (isHeading) {
      outline[level] = text;
      outline.length = level + 1;
    }
    if (isHeading && node) {
      heading = text;
      headingLevel = Number(tag[1]);
      // The heading labels what follows it inside its container (a card, a
      // section); once that container ends, the previous heading applies again.
      let scope = node.parent;
      while (scope?.parent && scope !== $root.get(0) && collapse($(scope).text()) === collapse($(node).text())) scope = scope.parent;
      headingStack.push({ scope, heading: text, level: headingLevel });
    }
  };

  const walk = (node) => {
    for (const child of node.children ?? []) {
      if (child.type === 'text') {
        buf += child.data;
        continue;
      }
      if (child.type !== 'tag' && child.type !== 'script' && child.type !== 'style') continue;
      const tag = child.name.toLowerCase();
      if (tag === 'br') {
        buf += '\n';
        continue;
      }
      if (tag === 'img') {
        const alt = $(child).attr('alt');
        if (alt && alt.length > 3 && !/\.(jpe?g|png|gif|webp)$/i.test(alt)) buf += ` ${alt} `;
        continue;
      }
      if (tag === 'tr') {
        // A table row is one listing: keep its cells together.
        flush();
        const cells = $(child)
          .children('td, th')
          .map((_, c) => collapse($(c).text()).replace(/\n/g, ' '))
          .get()
          .filter(Boolean);
        buf = cells.join(' | ');
        $(child).find('a[href]').each((_, a) => pushLink(a));
        flush('tr', child);
        continue;
      }
      if (tag === 'a') {
        if ($(child).find([...BLOCK_TAGS].join(',')).length) flush();
        pushLink(child);
        buf += ' ';
        walk(child);
        buf += ' ';
        continue;
      }
      if (BLOCK_TAGS.has(tag)) {
        flush();
        walk(child);
        flush(tag, child);
      } else {
        walk(child);
      }
    }
    // Leaving a heading's container: that heading no longer applies.
    let popped = false;
    while (headingStack.length && headingStack.at(-1).scope === node) {
      flush();
      headingStack.pop();
      popped = true;
    }
    if (popped) {
      heading = headingStack.at(-1)?.heading ?? null;
      headingLevel = headingStack.at(-1)?.level ?? 1;
    }
  };

  function pushLink(a) {
    const href = absUrl($(a).attr('href'), base);
    if (!href) return;
    const words = [];
    const gather = (n) => (n.type === 'text' ? words.push(n.data) : (n.children ?? []).forEach(gather));
    gather(a);
    const text = collapse(words.join(' ')).replace(/\n/g, ' ') || collapse($(a).attr('title') ?? '') || collapse($(a).find('img').attr('alt') ?? '');
    links.push({ text: text.length > 120 ? text.slice(0, 117) + '…' : text, url: href });
  }

  walk($root.get(0));
  flush();
  return { blocks, title };
}

function dedupeLinks(links) {
  const seen = new Set();
  return links.filter((l) => !seen.has(l.url) && seen.add(l.url));
}
