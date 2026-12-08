// Shared client logic: the "More" menu, API-backed forms, product reviews, and the cart.
(() => {
  const bugs = new Set((document.body.dataset.bugs || '').split(' ').filter(Boolean));
  const money = (cents) => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toFixed(2)}`;

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  // ------------------------------------------------------------ "More" dropdown menu
  const moreButton = document.getElementById('more-button');
  const moreMenu = document.getElementById('more-menu');
  if (moreButton && moreMenu) {
    const setMenu = (open) => {
      moreButton.setAttribute('aria-expanded', String(open));
      moreMenu.hidden = !open;
    };
    moreButton.addEventListener('click', () => setMenu(moreMenu.hidden));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !moreMenu.hidden) {
        setMenu(false);
        moreButton.focus();
      }
    });
    document.addEventListener('click', (e) => {
      if (!moreMenu.hidden && !e.target.closest('.more')) setMenu(false);
    });
  }

  // ------------------------------------------------------------ forms posting JSON to /api/*
  for (const form of document.querySelectorAll('form[data-api]')) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const status = form.querySelector('.form-status');
      for (const p of form.querySelectorAll('.field-error')) p.textContent = '';
      for (const c of form.querySelectorAll('[aria-invalid]')) c.removeAttribute('aria-invalid');
      status.className = 'form-status';
      status.textContent = 'Sending…';

      let res;
      let data;
      try {
        res = await fetch(form.dataset.api, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        data = await res.json();
      } catch {
        status.classList.add('is-error');
        status.textContent = 'Network error. Please try again.';
        return;
      }

      if (res.ok) {
        status.classList.add('is-success');
        status.textContent = data.message;
        if (form.dataset.api !== '/api/cart') form.reset();
        return;
      }
      status.classList.add('is-error');
      status.textContent = data.message || 'Something went wrong.';
      for (const [field, message] of Object.entries(data.errors || {})) {
        const control = form.elements.namedItem(field);
        const hint = document.getElementById(`${field}-error`);
        if (hint) hint.textContent = message;
        if (control && control.setAttribute) control.setAttribute('aria-invalid', 'true');
      }
    });
  }

  // ------------------------------------------------------------ product reviews
  const reviewsBox = document.getElementById('reviews');
  if (reviewsBox) {
    fetch(`/api/reviews/${reviewsBox.dataset.productId}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((reviews) => {
        const list = el('ul', { className: 'reviews' });
        for (const r of reviews) {
          list.append(
            el('li', {}, el('strong', {}, r.author), ` – rated ${r.rating} out of 5. ${r.text}`),
          );
        }
        reviewsBox.replaceChildren(reviews.length ? list : el('p', {}, 'No reviews yet.'));
      })
      .catch(() => {
        reviewsBox.replaceChildren(el('p', {}, 'Reviews are unavailable right now.'));
      });
  }

  // ------------------------------------------------------------ cart (runs last: B04 throws here)
  const cartData = document.getElementById('cart-data');
  if (cartData) {
    const cart = JSON.parse(cartData.textContent);
    const box = document.getElementById('cart');
    // B04: reads `lines`, a field the cart data never has, so this throws a TypeError on load.
    const items = bugs.has('B04') ? cart.lines.map((l) => l) : cart.items;
    if (items.length === 0) {
      box.replaceChildren(el('p', {}, 'Your cart is empty.'));
    } else {
      const list = el('ul', { className: 'cart-lines' });
      for (const i of items)
        list.append(el('li', {}, `${i.qty} × ${i.name} – ${money(i.lineTotal)}`));
      box.replaceChildren(
        list,
        el('p', { className: 'total' }, `Total: ${money(cart.total)}`),
        el('p', {}, el('a', { className: 'btn', href: '/checkout' }, 'Proceed to checkout')),
      );
    }
  }
})();
