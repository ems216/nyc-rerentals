// Best-effort labels pulled from a listing's text, used for filters in the feed
// (and later, for personal alerts). Missing a label is fine; a wrong one is not,
// so these only match clear wording.

const BOROUGH_WORDS = [
  ['Bronx', /\bbronx\b/i],
  ['Brooklyn', /\bbrooklyn\b/i],
  ['Manhattan', /\b(manhattan|harlem|washington heights|inwood|lower east side|east village|chelsea|upper (east|west) side)\b/i],
  ['Queens', /\b(queens|astoria|long island city|jamaica|flushing|far rockaway|arverne|corona|elmhurst|jackson heights|ridgewood)\b/i],
  ['Staten Island', /\bstaten island\b/i],
];

function boroughFromZip(zip) {
  const n = Number(zip);
  if (n >= 10001 && n <= 10282) return 'Manhattan';
  if (n >= 10301 && n <= 10314) return 'Staten Island';
  if (n >= 10451 && n <= 10475) return 'Bronx';
  if (n >= 11201 && n <= 11256) return 'Brooklyn';
  if ((n >= 11004 && n <= 11109) || (n >= 11351 && n <= 11697)) return 'Queens';
  return null;
}

const NUM = { studio: 0, one: 1, two: 2, three: 3, four: 4, five: 5 };

export function tagListing(text, source = {}) {
  const boroughs = new Set();
  for (const [name, re] of BOROUGH_WORDS) if (re.test(text)) boroughs.add(name);
  for (const m of text.matchAll(/\b(?:ny|new york)[,.]?\s+(1[01]\d{3})\b/gi)) {
    const b = boroughFromZip(m[1]);
    if (b) boroughs.add(b);
  }
  if (boroughs.size === 0 && source.borough) boroughs.add(source.borough);

  const bedrooms = new Set();
  if (/\b(studios?|efficiency)\b/i.test(text)) bedrooms.add(0);
  for (const m of text.matchAll(/\b([1-5]|one|two|three|four|five)\s*[- ]?\s*(?:br\b|bd\b|bdr?m?s?\b|beds?\b|bedrooms?\b)/gi)) {
    const v = m[1].toLowerCase();
    bedrooms.add(/\d/.test(v) ? Number(v) : NUM[v]);
  }

  const rents = [];
  for (const m of text.matchAll(/\$\s?(\d{1,2},\d{3}|\d{3,4})(?:\.\d{2})?(?![\d,])/g)) {
    const v = Number(m[1].replace(',', ''));
    if (v >= 200 && v <= 15000 && !rents.includes(v)) rents.push(v);
  }

  return {
    boroughs: [...boroughs],
    bedrooms: [...bedrooms].sort((a, b) => a - b),
    rents: rents.sort((a, b) => a - b).slice(0, 10),
  };
}
