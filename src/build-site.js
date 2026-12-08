#!/usr/bin/env node
// Builds the static website into dist/: the pages in site/ plus the latest
// data (feed and status) and config.js (the email backend's address).
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { readJson } from './store.js';

const OUT = 'dist';
const FEED_SIZE = 300;

rmSync(OUT, { recursive: true, force: true });
cpSync('site', OUT, { recursive: true });
mkdirSync(`${OUT}/data`, { recursive: true });

const listings = readJson('listings.json', []);
const status = readJson('status.json', { generated_at: null, sources: {} });
writeFileSync(`${OUT}/data/feed.json`, JSON.stringify({ generated_at: status.generated_at, listings: listings.slice(0, FEED_SIZE) }));
writeFileSync(`${OUT}/data/status.json`, JSON.stringify(status));

const config = { apiBase: process.env.API_BASE || '' };
writeFileSync(`${OUT}/config.js`, `window.RR_CONFIG = ${JSON.stringify(config)};\n`);
writeFileSync(`${OUT}/.nojekyll`, '');
console.log(`Built ${OUT}/ with ${Math.min(listings.length, FEED_SIZE)} listings${config.apiBase ? '' : ' (email sign-up off: API_BASE not set)'}`);
