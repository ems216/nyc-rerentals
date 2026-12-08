// All state lives as JSON files in DATA_DIR (in production, a separate "data"
// branch of the repo, so the code history stays clean).
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const DATA_DIR = process.env.DATA_DIR ?? 'data';

export function readJson(name, fallback) {
  const p = join(DATA_DIR, name);
  if (!existsSync(p)) return fallback;
  return JSON.parse(readFileSync(p, 'utf8'));
}

export function writeJson(name, value) {
  const p = join(DATA_DIR, name);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1) + '\n');
  renameSync(tmp, p);
}

/** Fingerprints already seen on one source's page, or null if it was never checked. */
export function readSeen(id) {
  const v = readJson(`seen/${id}.json`, null);
  return v ? new Set(v.fingerprints) : null;
}

export function writeSeen(id, set) {
  writeJson(`seen/${id}.json`, { fingerprints: [...set].sort() });
}
