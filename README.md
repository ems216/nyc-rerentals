# NYC Affordable Re-Rentals

A public site that checks about 30 management companies' re-rental pages every hour, posts every new listing in a "Latest re-rentals" feed, and emails subscribers when something new appears.

Re-rentals are vacancies in HPD, HDC and Housing Connect buildings that the management company fills directly, with no new lottery. They are posted on many small websites and go fast.

## How it works

```
GitHub Actions (hourly)
  ├─ src/check.js     load each page in sources.yaml once → find never-seen listings
  ├─ src/notify.js    hand new listings to the email backend
  ├─ save state       commit to the "data" branch
  └─ src/build-site.js → GitHub Pages (feed + status page)

Cloudflare Worker (worker/)   sign-up, confirm, unsubscribe, send alerts via Resend
```

**Finding new listings.** Each page is broken into text blocks: paragraphs, headings, list items, table rows. Each block is fingerprinted from its text together with the heading it sits under, so "1 BR $1,500" under two different buildings counts as two different listings. A block is **new** only if that fingerprint has never been seen on that page. Fingerprints are never forgotten, so:

- removed listings and reordering never alert;
- a listing taken down and posted again later doesn't alert either;
- new blocks next to each other are grouped into one listing (one building card = one alert).

Protections against false alerts:
- The **first check** of a page only learns what's there; alerts start with the next new listing.
- Text that changes by itself is ignored: "Last updated…", copyright lines, "2 hours ago", nav, header and footer.
- If **most of a page changes at once** (20+ new blocks and 60%+ of the page), it was almost certainly redesigned. It is re-learned without alerts and flagged on the status page.
- Bot-check pages ("Just a moment…", captchas, HTTP 403/429) are marked **Blocks us**, not read as listings.

**Failures.** Each site gets one page load per run. On an error it is retried twice (after 5s and 20s). If it still fails, it shows as **Unreachable** on the status page and nobody is emailed. Sites that block us, or that have been unreachable for a day, are listed under **Check these by hand**.

## Editing the list of sites

Everything is in [`sources.yaml`](sources.yaml). Instructions for each field are at the top of that file. Set `js: true` for pages that load their listings with JavaScript. Set `manual: true` to list a site under "check by hand" without fetching it.

Never change an existing `id`: the checker uses it to remember what it has seen on that page.

To see exactly what the checker reads on a page, without saving anything:

```bash
npm run check -- --only clinton --dry-run --show-blocks
```

If a page has noisy text that keeps changing, add an `ignore:` pattern. If the listings sit inside one part of the page, add a `root:` CSS selector.

## Setup

### 1. The repo and the website

1. Push this repo to GitHub.
2. Go to **Settings → Pages → Source** and choose **GitHub Actions**.
3. Go to **Settings → Secrets and variables → Actions → Variables** and add `SITE_URL` with your Pages address (for example `https://you.github.io/nyc-rerentals`).
4. Go to **Actions → Hourly check → Run workflow**. The first run learns every page; after that, it alerts only on new listings. The workflow creates the `data` branch itself.

The site works without email. Until email is set up, the sign-up box says "coming soon."

### 2. Email alerts (Cloudflare Worker + Resend)

You need a free [Cloudflare](https://dash.cloudflare.com) account and a [Resend](https://resend.com) account with a verified sending domain.

```bash
cd worker
npm install
npx wrangler login
npx wrangler d1 create rerentals        # copy the database_id into wrangler.toml
npm run db:init                        # create the tables
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put NOTIFY_SECRET  # paste a long random string, e.g. from: openssl rand -hex 32
```

In `worker/wrangler.toml`, set `SITE_URL` (your Pages address) and `MAIL_FROM` (an address on your verified domain). Then deploy:

```bash
npm run deploy
```

Back in GitHub:
- Add an Actions **secret** `NOTIFY_SECRET` with the same value you set in the Worker.
- Add an Actions **variable** `API_BASE` with the Worker's address (for example `https://nyc-rerentals-api.you.workers.dev`).

Then re-run the workflow so the site picks up the sign-up form.

**How email works.**
- **Sign-up is double opt-in.** The site shows the same reply whether or not an address is already subscribed, and an address gets at most one confirm email per 10 minutes. A hidden honeypot field filters simple bots.
- **Each hourly run sends at most one email per person,** and only if something is new. A run that fails part-way resumes next hour without emailing anyone twice: sends are tracked by batch id and use a Resend idempotency key.
- **Every email has a one-click unsubscribe link,** plus `List-Unsubscribe` headers, so Gmail and Apple Mail show their own unsubscribe button. The unsubscribe page has an "oops, keep sending them" button.
- **Limits:** each call to the Worker sends to up to 800 people, and the notifier keeps calling until everyone has the alert. Resend's free tier covers 3,000 emails a month (100 a day), so a real audience needs a paid Resend plan.

## Development

```bash
npm install
npm test                                   # checker + email backend tests
npm run check -- --only afny --dry-run     # try a site
npm run check                              # full run, saves to ./data
npm run build && npx serve dist            # preview the site
```

For JS sites outside GitHub Actions, run `npx playwright install chromium` once, or point `CHROMIUM_PATH` at an existing Chromium.

## Data

The `data` branch holds:
- `listings.json`: every listing found (newest first; the most recent 5,000 are kept);
- `status.json`: the last check of each site;
- `seen/<id>.json`: fingerprints seen on each page;
- `outbox.json`: listings waiting to be emailed.

The site shows the latest 300 listings.

## Roadmap: accounts and personal alerts

The pieces are in place for step 4: passwordless accounts where people pick which sites, boroughs and sizes to follow.

- Every listing already carries `tags` (boroughs, bedroom counts, rents) read from its text, and the feed filters on them.
- The `subscribers` table and its per-person `token` work as a magic-link login: email a sign-in link, then set a session cookie.
- Plan: add a `prefs` JSON column (sites, boroughs, sizes). In `notify`, filter `listings` per subscriber before building their email, and skip people with no matching listings. The personal feed is the same `feed.json`, filtered with the saved prefs.

Untagged listings (no borough or size in the text) should still be sent to everyone who follows that site, so nobody misses a unit because its text was vague.
