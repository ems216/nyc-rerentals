(() => {
  'use strict';
  const cfg = window.RR_CONFIG || {};
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const PAGE = 30;
  const NEW_HOURS = 6;
  const SIZE = ['Studio', '1 BR', '2 BR', '3 BR', '4 BR', '5 BR'];

  let listings = [];
  let shown = PAGE;

  function ago(iso) {
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} hour${h > 1 ? 's' : ''} ago`;
    const d = Math.round(h / 24);
    if (d < 14) return `${d} day${d > 1 ? 's' : ''} ago`;
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function money(n) {
    return '$' + n.toLocaleString('en-US');
  }

  // ---- Filters (kept in the address bar, so a filtered view can be shared) ----
  const params = new URLSearchParams(location.search);
  const filters = { borough: params.get('borough') || '', size: params.get('size') || '', source: params.get('source') || '' };

  function matches(l) {
    const t = l.tags || {};
    if (filters.borough && !(t.boroughs || []).includes(filters.borough)) return false;
    if (filters.size !== '') {
      const want = Number(filters.size);
      const beds = t.bedrooms || [];
      if (!(want === 3 ? beds.some((b) => b >= 3) : beds.includes(want))) return false;
    }
    if (filters.source && l.source_id !== filters.source) return false;
    return true;
  }

  function syncFilters() {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v !== '') p.set(k, v);
    history.replaceState(null, '', `${location.pathname}${p.toString() ? '?' + p : ''}${location.hash}`);
    $('[data-clear]').hidden = !Object.values(filters).some((v) => v !== '');
  }

  // ---- Rendering ----
  function card(l) {
    const node = $('#card').content.firstElementChild.cloneNode(true);
    const isNew = Date.now() - Date.parse(l.found_at) < NEW_HOURS * 3600000;
    node.classList.toggle('is-new', isNew);
    $('.src', node).textContent = l.source_name;
    const when = $('.when', node);
    if (isNew) when.innerHTML = '<span class="new">NEW</span>';
    const time = document.createElement('time');
    time.dateTime = l.found_at;
    time.title = new Date(l.found_at).toLocaleString('en-US');
    time.textContent = `Found ${ago(l.found_at)}`;
    when.append(time);
    $('.title', node).textContent = l.title || '';

    const t = l.tags || {};
    const chips = [
      ...(t.boroughs || []),
      ...(t.bedrooms || []).map((b) => SIZE[b] || `${b} BR`),
      ...(t.rents && t.rents.length ? [t.rents.length > 1 ? `${money(t.rents[0])}–${money(t.rents[t.rents.length - 1])}` : money(t.rents[0])] : []),
    ];
    const ul = $('.chips', node);
    for (const c of chips) {
      const li = document.createElement('li');
      li.textContent = c;
      ul.append(li);
    }

    const text = $('.text', node);
    text.textContent = l.text;
    if (l.text.split('\n').length > 6 || l.text.length > 420) {
      text.classList.add('clamped');
      const btn = $('.expand', node);
      btn.hidden = false;
      btn.addEventListener('click', () => {
        text.classList.remove('clamped');
        btn.remove();
      });
    }

    const actions = $('.actions', node);
    const links = (l.links || []).filter((x) => /^https?:/.test(x.url));
    const main = $('.btn', node);
    main.href = links[0] ? links[0].url : l.source_url;
    main.textContent = links[0] ? 'Open listing' : 'Open the page';
    for (const x of links.slice(1, 4)) {
      const a = document.createElement('a');
      a.href = x.url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = x.text || 'Link';
      actions.append(a);
    }
    if (links[0]) {
      const a = document.createElement('a');
      a.href = l.source_url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = `${l.source_name} page`;
      actions.append(a);
    }
    return node;
  }

  function render() {
    const list = listings.filter(matches);
    const ol = $('[data-cards]');
    ol.replaceChildren(...list.slice(0, shown).map(card));
    $('[data-more]').hidden = list.length <= shown;
    const empty = $('[data-empty]');
    empty.hidden = list.length > 0;
    if (!list.length) {
      empty.textContent = listings.length
        ? 'No listings match these filters right now. Try "All", or sign up above to hear about the next one.'
        : 'No new re-rentals found yet. We check every hour; sign up above and we’ll email you the moment one is posted.';
    }
  }

  function renderChecked(status) {
    const el = $('[data-checked]');
    if (!status || !status.generated_at) return;
    const all = Object.values(status.sources || {});
    const down = all.filter((s) => s.state === 'down' || s.state === 'blocked').length;
    $$('[data-source-count]').forEach((n) => (n.textContent = `${all.length} management company sites`));
    el.innerHTML = '';
    el.append(`Last checked ${ago(status.generated_at)} · `);
    const a = document.createElement('a');
    a.href = 'status.html';
    a.textContent = down ? `${down} site${down > 1 ? 's' : ''} unreachable` : `all ${all.length} sites OK`;
    if (down) a.className = 'warn';
    el.append(a);
  }

  function fillSources(status) {
    const sel = $('[data-filter="source"]');
    const names = Object.entries((status && status.sources) || {})
      .map(([id, s]) => [id, s.name])
      .sort((a, b) => a[1].localeCompare(b[1]));
    for (const [id, name] of names) {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = name;
      sel.append(o);
    }
    sel.value = filters.source;
  }

  async function getJson(path) {
    const r = await fetch(`${path}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return r.json();
  }

  async function load(first) {
    try {
      const [feed, status] = await Promise.all([getJson('data/feed.json'), getJson('data/status.json').catch(() => null)]);
      listings = feed.listings || [];
      if (first) fillSources(status);
      renderChecked(status);
      render();
    } catch (e) {
      if (first) {
        const empty = $('[data-empty]');
        empty.hidden = false;
        empty.textContent = 'Couldn’t load listings. Check your connection and refresh the page.';
      }
    }
  }

  // ---- Wire up ----
  for (const sel of $$('[data-filter]')) {
    const k = sel.dataset.filter;
    sel.value = filters[k];
    sel.addEventListener('change', () => {
      filters[k] = sel.value;
      shown = PAGE;
      syncFilters();
      render();
    });
  }
  $('[data-clear]').addEventListener('click', () => {
    for (const k of Object.keys(filters)) filters[k] = '';
    $$('[data-filter]').forEach((s) => (s.value = ''));
    syncFilters();
    render();
  });
  $('[data-more]').addEventListener('click', () => {
    shown += PAGE;
    render();
  });
  syncFilters();
  load(true);
  // New listings land hourly; refresh quietly while the tab is open.
  setInterval(() => document.visibilityState === 'visible' && load(false), 5 * 60000);

  // ---- Sign-up ----
  const form = $('#alerts');
  const msg = $('.signup-msg', form);
  if (!cfg.apiBase) {
    form.classList.add('off');
    msg.textContent = 'Email alerts are coming soon. For now, bookmark this page: it updates every hour.';
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!cfg.apiBase) return;
    const email = form.email.value.trim();
    msg.className = 'signup-msg';
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      msg.classList.add('err');
      msg.textContent = 'Please enter a valid email address.';
      form.email.focus();
      return;
    }
    const btn = $('button', form);
    btn.disabled = true;
    try {
      const r = await fetch(`${cfg.apiBase.replace(/\/$/, '')}/api/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, website: form.website.value }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || 'Something went wrong. Please try again.');
      msg.classList.add('ok');
      msg.textContent = body.message || 'Check your inbox to confirm.';
      form.reset();
    } catch (err) {
      msg.classList.add('err');
      msg.textContent = err.message === 'Failed to fetch' ? 'Couldn’t reach the server. Please try again.' : err.message;
    } finally {
      btn.disabled = false;
    }
  });
})();
