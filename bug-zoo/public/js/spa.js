// The /account mini-SPA: tabs switch views with the History API (pushState + popstate).
(() => {
  const bugs = new Set((document.body.dataset.bugs || '').split(' ').filter(Boolean));
  const panel = document.getElementById('account-panel');
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const money = (cents) => `$${(cents / 100).toFixed(2)}`;

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  const viewFromPath = (p) => {
    const m = /^\/account(?:\/(profile|orders|settings))?\/?$/.exec(p);
    return m ? m[1] || '' : '';
  };

  function renderOrders() {
    const status = el('p', {}, 'Loading orders…');
    panel.replaceChildren(el('h2', {}, 'Orders'), status);
    const showList = (orders) => {
      status.replaceWith(
        orders.length
          ? el('ul', {}, ...orders.map((o) => el('li', {}, `Order #${o.id} – ${money(o.total)}`)))
          : el('p', {}, 'You have no orders yet.'),
      );
    };
    const load = fetch('/api/orders').then((r) => r.json());
    if (bugs.has('B10')) {
      // B10: the API returns an array, so `.items` is undefined, and nothing catches the rejection.
      load.then((data) => showList(data.items.map((o) => o)));
    } else {
      load.then(showList).catch(() => {
        status.textContent = 'Could not load your orders.';
      });
    }
  }

  function renderSettings() {
    const status = el('p', { className: 'form-status', role: 'status' });
    status.setAttribute('aria-live', 'polite');
    const del = el(
      'button',
      { type: 'button', className: 'btn btn-danger', id: 'delete-account' },
      'Delete account',
    );
    del.addEventListener('click', async () => {
      const res = await fetch('/api/account/delete', { method: 'POST' });
      status.textContent = (await res.json()).message;
    });
    const optIn = el('input', { type: 'checkbox', id: 'newsletter', name: 'newsletter' });
    panel.replaceChildren(
      el('h2', {}, 'Settings'),
      el(
        'p',
        {},
        optIn,
        ' ',
        el('label', { htmlFor: 'newsletter' }, 'Email me about new products'),
      ),
      el('h3', {}, 'Danger zone'),
      el('p', {}, 'Deleting your account cannot be undone.'),
      del,
      status,
    );
  }

  const VIEWS = {
    '': () =>
      panel.replaceChildren(
        el('h2', {}, 'Overview'),
        el(
          'p',
          {},
          'Welcome back, Demo User. Use the tabs to see your profile, orders and settings.',
        ),
      ),
    profile: () =>
      panel.replaceChildren(
        el('h2', {}, 'Profile'),
        el(
          'dl',
          {},
          el('dt', {}, 'Name'),
          el('dd', {}, 'Demo User'),
          el('dt', {}, 'Email'),
          el('dd', {}, 'demo@example.test'),
        ),
      ),
    orders: renderOrders,
    settings: renderSettings,
  };

  function show(view, push) {
    const path = view ? `/account/${view}` : '/account';
    if (push && location.pathname !== path) history.pushState({ view }, '', path);
    for (const t of tabs) {
      const selected = t.dataset.view === view;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
      if (selected) {
        panel.setAttribute('aria-labelledby', t.id);
        document.title = `${t.textContent} · Account · Bug Zoo Outfitters`;
      }
    }
    VIEWS[view]();
  }

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => show(t.dataset.view, true));
    t.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      next.focus();
      show(next.dataset.view, true);
    });
  });
  window.addEventListener('popstate', () => show(viewFromPath(location.pathname), false));
  show(viewFromPath(location.pathname), false);
})();
