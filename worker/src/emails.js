// Email and page templates. Plain functions, no I/O, so they are easy to test.

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const BR = ['Studio', '1 BR', '2 BR', '3 BR', '4 BR', '5 BR'];
const MAX_IN_EMAIL = 40;

function tagLine(l) {
  const t = l.tags ?? {};
  const parts = [];
  if (t.boroughs?.length) parts.push(t.boroughs.join(', '));
  if (t.bedrooms?.length) parts.push(t.bedrooms.map((b) => BR[b] ?? `${b} BR`).join(', '));
  if (t.rents?.length) parts.push(t.rents.length > 1 ? `$${t.rents[0].toLocaleString('en-US')}–$${t.rents.at(-1).toLocaleString('en-US')}` : `$${t.rents[0].toLocaleString('en-US')}`);
  return parts.join(' · ');
}

function clip(s, n) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

export function alertSubject(listings) {
  const names = [...new Set(listings.map((l) => l.source_name))];
  const who = names.length <= 2 ? names.join(' & ') : `${names.slice(0, 2).join(', ')} +${names.length - 2} more`;
  return `${listings.length} new re-rental${listings.length > 1 ? 's' : ''}: ${who}`;
}

/** The hourly alert for one subscriber. */
export function alertEmail(listings, { siteUrl, unsubscribeUrl }) {
  const shown = listings.slice(0, MAX_IN_EMAIL);
  const more = listings.length - shown.length;

  const text = [
    `New affordable re-rentals just posted. Good units go fast: apply directly with the management company.`,
    '',
    ...shown.flatMap((l) => {
      const link = l.links?.[0]?.url ?? l.source_url;
      return [
        `■ ${l.source_name}${l.title ? ` — ${clip(l.title, 140)}` : ''}`,
        ...(tagLine(l) ? [`  ${tagLine(l)}`] : []),
        ...clip(l.text, 500).split('\n').map((x) => `  ${x}`),
        `  Listing: ${link}`,
        ...(link !== l.source_url ? [`  Page: ${l.source_url}`] : []),
        '',
      ];
    }),
    ...(more > 0 ? [`…and ${more} more: ${siteUrl}`, ''] : []),
    `All recent listings: ${siteUrl}`,
    '',
    `You get this because you signed up for re-rental alerts. Stop these emails: ${unsubscribeUrl}`,
  ].join('\n');

  const card = (l) => {
    const link = l.links?.[0]?.url ?? l.source_url;
    const tags = tagLine(l);
    return `<tr><td style="padding:16px 0;border-top:1px solid #e3e6ea">
<div style="font-size:13px;color:#5b6470;text-transform:uppercase;letter-spacing:.03em">${esc(l.source_name)}</div>
${l.title ? `<div style="font-size:17px;font-weight:700;color:#14181f;margin:4px 0">${esc(clip(l.title, 140))}</div>` : ''}
${tags ? `<div style="font-size:14px;color:#0b5d3b;font-weight:600;margin:4px 0">${esc(tags)}</div>` : ''}
<div style="font-size:15px;color:#2a313b;line-height:1.45;margin:6px 0">${esc(clip(l.text, 500)).replace(/\n/g, '<br>')}</div>
<a href="${esc(link)}" style="display:inline-block;margin-top:6px;background:#0b5d3b;color:#fff;text-decoration:none;padding:9px 14px;border-radius:6px;font-weight:600;font-size:15px">Open listing</a>
${link !== l.source_url ? ` <a href="${esc(l.source_url)}" style="margin-left:10px;color:#0b5d3b;font-size:14px">Source page</a>` : ''}
</td></tr>`;
  };

  const html = `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:10px;padding:20px 22px">
<tr><td><div style="font-size:20px;font-weight:800;color:#14181f">${esc(alertSubject(listings))}</div>
<p style="font-size:15px;color:#2a313b;line-height:1.45">Just posted. Good units go fast, so apply directly with the management company as soon as you can.</p></td></tr>
${shown.map(card).join('\n')}
${more > 0 ? `<tr><td style="padding:12px 0;font-size:15px"><a href="${esc(siteUrl)}" style="color:#0b5d3b">…and ${more} more on the site</a></td></tr>` : ''}
<tr><td style="padding-top:18px;border-top:1px solid #e3e6ea;font-size:13px;color:#5b6470;line-height:1.5">
<a href="${esc(siteUrl)}" style="color:#0b5d3b">See all recent re-rentals</a><br>
Always check details and income rules with the management company. Never pay anyone to "hold" an apartment.<br>
You get this because you signed up for re-rental alerts. <a href="${esc(unsubscribeUrl)}" style="color:#5b6470">Unsubscribe</a></td></tr>
</table></td></tr></table></body></html>`;

  return { subject: alertSubject(listings), text, html };
}

export function confirmEmail({ confirmUrl, siteUrl }) {
  const subject = 'Confirm your NYC re-rental alerts';
  const text = `Tap to start getting alerts when new affordable re-rentals are posted:\n${confirmUrl}\n\nIf you didn't sign up, ignore this email and you won't hear from us.\n\n${siteUrl}`;
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;background:#f4f5f7;padding:20px">
<div style="max-width:520px;margin:auto;background:#fff;border-radius:10px;padding:24px">
<h1 style="font-size:20px;margin:0 0 10px">One tap to turn on alerts</h1>
<p style="font-size:15px;line-height:1.5;color:#2a313b">You'll get an email when new affordable re-rentals are posted (at most once an hour, only when something is new).</p>
<p><a href="${esc(confirmUrl)}" style="display:inline-block;background:#0b5d3b;color:#fff;text-decoration:none;padding:12px 18px;border-radius:6px;font-weight:700">Confirm my email</a></p>
<p style="font-size:13px;color:#5b6470">If you didn't sign up, ignore this email and you won't hear from us.</p>
</div></body></html>`;
  return { subject, text, html };
}

/** Small standalone page for confirm/unsubscribe results. */
export function page({ title, body, siteUrl }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="noindex">
<style>body{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;background:#f4f5f7;color:#14181f;margin:0;padding:24px}
main{max-width:520px;margin:10vh auto;background:#fff;border-radius:12px;padding:28px}h1{font-size:22px;margin:0 0 12px}p{line-height:1.5}
a,button{color:#0b5d3b;font-size:16px}button{background:none;border:1px solid #0b5d3b;border-radius:6px;padding:8px 14px;cursor:pointer}</style></head>
<body><main><h1>${esc(title)}</h1>${body}<p><a href="${esc(siteUrl)}">← Back to the latest re-rentals</a></p></main></body></html>`;
}
