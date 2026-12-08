import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export const BOROUGHS = ['Bronx', 'Brooklyn', 'Manhattan', 'Queens', 'Staten Island'];

/** Load and validate sources.yaml. Throws with a readable message on mistakes. */
export function loadSources(path = 'sources.yaml') {
  const doc = parse(readFileSync(path, 'utf8'));
  const list = doc?.sources;
  if (!Array.isArray(list) || list.length === 0) throw new Error(`${path}: no "sources:" list found`);
  const ids = new Set();
  return list.map((s, i) => {
    const where = `${path}: source #${i + 1}${s?.id ? ` (${s.id})` : ''}`;
    if (!s || typeof s !== 'object') throw new Error(`${where}: not an entry`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(s.id ?? '')) throw new Error(`${where}: id must be lowercase letters, numbers and dashes`);
    if (ids.has(s.id)) throw new Error(`${where}: duplicate id`);
    ids.add(s.id);
    if (!s.name) throw new Error(`${where}: missing name`);
    try {
      const u = new URL(s.url);
      if (!/^https?:$/.test(u.protocol)) throw new Error();
    } catch {
      throw new Error(`${where}: url is not a valid http(s) address`);
    }
    if (s.borough && !BOROUGHS.includes(s.borough)) throw new Error(`${where}: borough must be one of ${BOROUGHS.join(', ')}`);
    const ignore = (s.ignore ?? []).map((p) => {
      try {
        return new RegExp(p, 'i');
      } catch (e) {
        throw new Error(`${where}: bad ignore pattern ${JSON.stringify(p)}: ${e.message}`);
      }
    });
    return {
      id: s.id,
      name: String(s.name),
      url: s.url,
      js: Boolean(s.js),
      manual: Boolean(s.manual),
      borough: s.borough ?? null,
      root: s.root ?? null,
      ignore,
      note: s.note ?? null,
    };
  });
}
