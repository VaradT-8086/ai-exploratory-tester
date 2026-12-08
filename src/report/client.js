/* global document, navigator, setTimeout, URL */
// Report interactions: filters, site-map tree, row expansion, screenshot lightbox, copy buttons.
// All markup is rendered (and escaped) on the server. This script never builds HTML: it only reads
// data attributes, toggles `hidden`/`open` and sets `textContent`, so it works offline on file://.
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const all = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  let data = { pages: [] };
  try {
    data = JSON.parse($('data').textContent);
  } catch {
    // The report still works without the data block; only the page chip label is lost.
  }
  const pagePath = new Map(
    data.pages.map((p) => {
      try {
        const u = new URL(p.url);
        return [p.id, u.pathname + u.search];
      } catch {
        return [p.id, p.url];
      }
    }),
  );

  // ---- Filters -----------------------------------------------------------
  const state = { sev: '', type: '', q: '', page: '' };
  const issues = all('tbody.issue');
  const sevSel = $('f-sev');
  const typeSel = $('f-type');
  const search = $('f-q');
  const chip = $('f-page');
  const count = $('count');

  function matches(tb) {
    const d = tb.dataset;
    return (
      (!state.sev || d.sev === state.sev) &&
      (!state.type || d.type === state.type) &&
      (!state.page || d.pages.split(' ').includes(state.page)) &&
      (!state.q || d.text.includes(state.q))
    );
  }

  function apply() {
    let shown = 0;
    for (const tb of issues) {
      tb.hidden = !matches(tb);
      if (!tb.hidden) shown += 1;
    }
    count.textContent = `Showing ${shown} of ${issues.length} issues`;
    $('no-issues').hidden = shown > 0;
    chip.hidden = !state.page;
    $('f-page-label').textContent = pagePath.get(state.page) || state.page;
    for (const c of all('.card')) {
      const d = c.dataset;
      const on =
        (d.sev !== undefined && d.sev === state.sev && !state.type) ||
        (d.type !== undefined && d.type === state.type && !state.sev) ||
        (d.all !== undefined && !state.sev && !state.type && !state.page && !state.q);
      c.setAttribute('aria-pressed', String(on));
    }
  }

  function setFilters(next) {
    Object.assign(state, next);
    sevSel.value = state.sev;
    typeSel.value = state.type;
    search.value = state.q;
    apply();
  }

  const scrollToIssues = () => $('issues').scrollIntoView({ block: 'start' });

  sevSel.addEventListener('change', () => setFilters({ sev: sevSel.value }));
  typeSel.addEventListener('change', () => setFilters({ type: typeSel.value }));
  search.addEventListener('input', () => setFilters({ q: search.value.trim().toLowerCase() }));
  $('f-page-clear').addEventListener('click', () => setFilters({ page: '' }));

  for (const c of all('.card')) {
    c.addEventListener('click', () => {
      const d = c.dataset;
      if (d.sev !== undefined) setFilters({ sev: d.sev, type: '' });
      else if (d.type !== undefined) setFilters({ type: d.type, sev: '' });
      else setFilters({ sev: '', type: '', q: '', page: '' });
      scrollToIssues();
    });
  }

  // ---- Site map ----------------------------------------------------------
  for (const b of all('#sitemap .pf')) {
    b.addEventListener('click', (e) => {
      e.preventDefault(); // inside <summary>: filter, don't toggle
      setFilters({ page: b.dataset.page });
      scrollToIssues();
    });
  }
  const setOpen = (open) => {
    for (const d of all('#sitemap details')) d.open = open;
  };
  $('tree-expand').addEventListener('click', () => setOpen(true));
  $('tree-collapse').addEventListener('click', () => setOpen(false));

  // ---- Row expansion -----------------------------------------------------
  for (const t of all('.toggle')) {
    t.addEventListener('click', () => {
      const detail = $(t.getAttribute('aria-controls'));
      const open = detail.hidden;
      detail.hidden = !open;
      t.setAttribute('aria-expanded', String(open));
    });
  }

  // ---- Lightbox ----------------------------------------------------------
  const box = $('lightbox');
  const boxImg = $('lightbox-img');
  for (const th of all('.thumb')) {
    th.addEventListener('click', () => {
      const img = th.querySelector('img');
      boxImg.src = img.src;
      boxImg.alt = img.alt;
      box.showModal();
    });
  }
  $('lightbox-close').addEventListener('click', () => box.close());
  // A click on the backdrop lands on the <dialog> itself.
  box.addEventListener('click', (e) => {
    if (e.target === box) box.close();
  });

  // ---- Copy buttons ------------------------------------------------------
  async function copyText(input) {
    try {
      await navigator.clipboard.writeText(input.value);
      return true;
    } catch {
      // No clipboard API (or no permission): fall back to selecting the text.
      input.select();
      return document.execCommand('copy');
    }
  }
  for (const b of all('.copy')) {
    b.addEventListener('click', async () => {
      const ok = await copyText($(b.dataset.copy));
      b.textContent = ok ? 'Copied' : 'Press Ctrl+C';
      setTimeout(() => (b.textContent = 'Copy'), 1500);
    });
  }

  apply();
})();
