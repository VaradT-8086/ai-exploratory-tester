// bug-zoo: a small demo shop with switchable seeded bugs (see bugs.json and WORKFLOW.md §13).
// Every bug is an `if (on('Bxx'))` branch next to the correct behaviour, so BUGS=none is clean.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { enabledIds, on } from './bugs.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
// B05 delay; overridable so tests don't have to wait 4 s.
const SEARCH_DELAY_MS = Number(process.env.ZOO_SEARCH_DELAY_MS ?? 4000);
const PAGE_SIZE = 4;

// ---------------------------------------------------------------- data (in memory, reset on restart)

const PRODUCTS = [
  {
    id: 1,
    name: 'Canvas Backpack',
    price: 4900,
    colour: '#2563eb',
    blurb: 'A 20-litre everyday backpack with a padded laptop sleeve.',
  },
  {
    id: 2,
    name: 'Steel Water Bottle',
    price: 1900,
    colour: '#059669',
    blurb: 'Keeps drinks cold for 24 hours and hot for 12.',
  },
  {
    id: 3,
    name: 'Wool Beanie',
    price: 2200,
    colour: '#dc2626',
    blurb: 'Soft merino wool, one size fits most.',
  },
  {
    id: 4,
    name: 'Trail Runners',
    price: 11900,
    colour: '#7c3aed',
    blurb: 'Grippy, light and comfortable over long distances.',
  },
  {
    id: 5,
    name: 'Rain Jacket',
    price: 8900,
    colour: '#0891b2',
    blurb: 'Waterproof, breathable and packs into its own pocket.',
  },
  {
    id: 6,
    name: 'Camp Mug',
    price: 1400,
    colour: '#ca8a04',
    blurb: 'Enamel mug that survives drops, campfires and dishwashers.',
  },
  {
    id: 7,
    name: 'Head Torch',
    price: 3400,
    colour: '#db2777',
    blurb: '400 lumens with a red night-vision mode.',
  },
  {
    id: 8,
    name: 'Trekking Poles',
    price: 6900,
    colour: '#4d7c0f',
    blurb: 'Collapsible aluminium poles with cork grips.',
  },
  {
    id: 9,
    name: 'Sun Hat',
    price: 2600,
    colour: '#ea580c',
    blurb: 'Wide brim, UPF 50 and a chin strap for windy days.',
  },
  {
    id: 10,
    name: 'Picnic Blanket',
    price: 3900,
    colour: '#9333ea',
    blurb: 'Water-resistant backing and a carry strap.',
  },
];
const PAGES = Math.ceil(PRODUCTS.length / PAGE_SIZE);

const REVIEWS = Object.fromEntries(
  PRODUCTS.map((p) => [
    p.id,
    [
      { author: 'Sam', rating: 5, text: `Really happy with the ${p.name.toLowerCase()}.` },
      { author: 'Alex', rating: 4, text: 'Good value, would buy again.' },
    ],
  ]),
);

// A demo account (shown on /login) and one item already in the cart, so a realistic login and a
// realistic checkout can succeed on a fresh server. A placed order puts the seeded item back, so
// later checkouts (the probe's edge sets) also start from a non-empty cart.
const DEMO_USER = { name: 'Demo Shopper', email: 'demo@bugzoo.test', password: 'bugzoo-demo-1' };
const users = new Map([[DEMO_USER.email, { ...DEMO_USER }]]); // email → { name, email, password }
const seedCart = () => [{ productId: 1, qty: 1 }];
let cart = seedCart(); // [{ productId, qty }]
const orders = []; // [{ id, total, items, createdAt }]
const stats = { deleteAccountClicks: 0 };

const findProduct = (id) => PRODUCTS.find((p) => p.id === Number(id));

function cartView() {
  const items = cart.map(({ productId, qty }) => {
    const p = findProduct(productId);
    return { productId, name: p.name, price: p.price, qty, lineTotal: p.price * qty };
  });
  return { items, total: items.reduce((sum, i) => sum + i.lineTotal, 0) };
}

// ---------------------------------------------------------------- validation

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text = (v) => (typeof v === 'string' ? v.trim() : '');

function validate(rules, body) {
  const errors = {};
  for (const [field, check] of Object.entries(rules)) {
    const message = check(body[field], body);
    if (message) errors[field] = message;
  }
  return errors;
}

const required = (label, max) => (v) => {
  const t = text(v);
  if (!t) return `${label} is required.`;
  if (t.length > max) return `${label} must be ${max} characters or fewer.`;
  return null;
};
const email = (v) => (EMAIL.test(text(v)) ? null : 'Enter a valid email address.');

const B13_STACK = [
  'RangeError: Cannot encode character U+1F600 as latin1',
  '    at encodeLatin1 (/app/lib/mailer.js:42:11)',
  '    at buildMessage (/app/lib/mailer.js:87:19)',
  '    at sendContactMail (/app/routes/contact.js:23:5)',
].join('\n');

function sendErrors(res, errors) {
  res.status(400).json({ message: 'Please fix the highlighted fields.', errors });
}

// ---------------------------------------------------------------- app

const app = express();
app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(dir, 'views'));
app.use(express.static(path.join(dir, 'public')));
app.use(express.json({ limit: '100kb' }));

app.use((req, res, next) => {
  res.locals.path = req.path;
  // Client-side bugs (B04, B10) read this; it is not exposed in the accessibility tree.
  res.locals.bugs = enabledIds().join(' ');
  res.locals.money = (cents) => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toFixed(2)}`;
  // B06: product images without alt text.
  res.locals.imgAlt = (p) => (on('B06') ? null : p.name);
  next();
});

// ---------------------------------------------------------------- pages

app.get('/', (req, res) => {
  res.render('home', { title: 'Home', featured: PRODUCTS.slice(0, 3) });
});

app.get('/products', (req, res, next) => {
  const page = req.query.page === undefined ? 1 : Number(req.query.page);
  if (!Number.isInteger(page) || page < 1 || page > PAGES) return next(); // → 404
  if (page === 3 && on('B02')) {
    throw new Error('Pagination cursor overflow on page 3');
  }
  const items = PRODUCTS.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  res.render('products', {
    title: page === 1 ? 'Products' : `Products – page ${page}`,
    items,
    page,
    pages: PAGES,
  });
});

app.get('/products/:id', (req, res, next) => {
  const product = findProduct(req.params.id);
  if (!product) return next();
  res.render('product', { title: product.name, product });
});

app.get('/search', async (req, res) => {
  if (on('B05')) {
    await new Promise((resolve) => setTimeout(resolve, SEARCH_DELAY_MS));
  }
  const q = text(req.query.q);
  const results = q ? PRODUCTS.filter((p) => p.name.toLowerCase().includes(q.toLowerCase())) : [];
  res.render('search', { title: q ? `Search: ${q}` : 'Search', q, results });
});

app.get('/cart', (req, res) => {
  res.render('cart', { title: 'Cart', cart: cartView() });
});

app.get('/checkout', (req, res) => {
  res.render('checkout', { title: 'Checkout', cart: cartView(), lowContrast: on('B08') });
});

// B12: the name field also loses its maxlength, so a long name reaches the server.
app.get('/signup', (req, res) => res.render('signup', { title: 'Sign up', nameMax: !on('B12') }));
app.get('/login', (req, res) => res.render('login', { title: 'Log in', demo: DEMO_USER }));
app.get('/contact', (req, res) => res.render('contact', { title: 'Contact', noLabels: on('B07') }));
app.get('/about', (req, res) => res.render('about', { title: 'About' }));

// B01: the footer links to /about-us; without the bug it is an alias of /about.
if (!on('B01')) {
  app.get('/about-us', (req, res) => res.render('about', { title: 'About' }));
}

// B09: More → Press links to /press; without the bug the page exists.
if (!on('B09')) {
  app.get('/press', (req, res) => res.render('press', { title: 'Press' }));
}

// The /account mini-SPA: the server returns the same shell for every view; spa.js renders it.
for (const route of ['/account', '/account/profile', '/account/orders', '/account/settings']) {
  app.get(route, (req, res) => res.render('account', { title: 'Account' }));
}

app.get('/images/products/:file', (req, res, next) => {
  const m = /^(\d+)\.svg$/.exec(req.params.file);
  const product = m && findProduct(m[1]);
  if (!product) return next();
  res
    .type('image/svg+xml')
    .send(
      `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">` +
        `<rect width="320" height="240" fill="${product.colour}"/>` +
        `<circle cx="160" cy="120" r="60" fill="#ffffff" fill-opacity="0.35"/></svg>`,
    );
});

app.get('/favicon.ico', (req, res) => res.sendFile(path.join(dir, 'public', 'favicon.svg')));

// ---------------------------------------------------------------- API

app.get('/api/products', (req, res) => res.json(PRODUCTS));

app.get('/api/reviews/:id', (req, res) => {
  if (on('B03')) {
    return res.status(500).json({ error: 'Internal Server Error' });
  }
  const reviews = REVIEWS[Number(req.params.id)];
  if (!reviews) return res.status(404).json({ error: 'Not found' });
  res.json(reviews);
});

app.get('/api/cart', (req, res) => res.json(cartView()));

app.post('/api/cart', (req, res) => {
  const body = req.body ?? {};
  const product = findProduct(body.productId);
  const qty = Number(body.qty);
  const errors = {};
  if (!product) errors.productId = 'Unknown product.';
  // B14: zero and negative quantities pass (only the upper bound is checked).
  const min = on('B14') ? -99 : 1;
  if (!Number.isInteger(qty) || qty < min || qty > 99)
    errors.qty = 'Quantity must be a whole number from 1 to 99.';
  if (Object.keys(errors).length) return sendErrors(res, errors);
  const line = qty > 0 && cart.find((l) => l.productId === product.id && l.qty > 0);
  if (line) line.qty = Math.min(99, line.qty + qty);
  else cart.push({ productId: product.id, qty }); // B14: a negative quantity gets its own line
  const view = cartView();
  res.status(201).json({
    message:
      `Added ${qty} × ${product.name} (${res.locals.money(product.price * qty)}). ` +
      `Cart total: ${res.locals.money(view.total)}.`,
    ...view,
  });
});

app.post('/api/signup', (req, res) => {
  const body = req.body ?? {};
  const errors = validate(
    {
      // B12: no length limit on the name (the crash comes below).
      name: required('Name', on('B12') ? Infinity : 100),
      email,
      // B11: an empty password slips through; only non-empty ones are checked.
      password: (v) =>
        (on('B11') && v === '') || (typeof v === 'string' && v.length >= 8)
          ? null
          : 'Password must be at least 8 characters.',
      confirm: (v, b) => (v === b.password ? null : 'Passwords do not match.'),
    },
    body,
  );
  if (Object.keys(errors).length) return sendErrors(res, errors);
  // B12: names over 255 characters overflow the (pretend) database column.
  if (on('B12') && text(body.name).length > 255) {
    throw new Error('value too long for column "name" (max 255)');
  }
  const key = text(body.email).toLowerCase();
  if (users.has(key)) {
    return res.status(409).json({
      message: 'An account with this email already exists.',
      errors: { email: 'Already registered.' },
    });
  }
  users.set(key, { name: text(body.name), email: key, password: body.password });
  res.status(201).json({ message: `Welcome, ${text(body.name)}! Your account has been created.` });
});

app.post('/api/login', (req, res) => {
  const body = req.body ?? {};
  const errors = validate({ email, password: required('Password', 200) }, body);
  if (Object.keys(errors).length) return sendErrors(res, errors);
  const user = users.get(text(body.email).toLowerCase());
  if (!user || user.password !== body.password) {
    return res.status(401).json({ message: 'Email or password is incorrect.' });
  }
  res.json({ message: `Welcome back, ${user.name}!` });
});

app.post('/api/contact', (req, res) => {
  const body = req.body ?? {};
  const errors = validate(
    { name: required('Name', 100), email, message: required('Message', 2000) },
    body,
  );
  if (Object.keys(errors).length) return sendErrors(res, errors);
  // B13: the mailer chokes on emoji and the raw stack trace is sent to the page. The stack is a
  // fixed string, so no real file path ever reaches a report.
  if (on('B13') && /\p{Extended_Pictographic}/u.test(text(body.message))) {
    return res.status(500).json({ message: B13_STACK });
  }
  res.json({ message: `Thanks, ${text(body.name)}. We will reply within two working days.` });
});

app.post('/api/checkout', (req, res) => {
  const body = req.body ?? {};
  const errors = validate(
    {
      name: required('Full name', 100),
      email,
      address: required('Address', 300),
      card: (v) =>
        /^\d{16}$/.test(text(v).replace(/[\s-]/g, '')) ? null : 'Card number must be 16 digits.',
    },
    body,
  );
  if (Object.keys(errors).length) return sendErrors(res, errors);
  const view = cartView();
  if (view.items.length === 0) return res.status(400).json({ message: 'Your cart is empty.' });
  const order = {
    id: 1000 + orders.length + 1,
    total: view.total,
    items: view.items,
    createdAt: new Date().toISOString(),
  };
  orders.push(order);
  cart = seedCart();
  res.status(201).json({
    message: `Order #${order.id} confirmed. Total ${res.locals.money(order.total)}.`,
    orderId: order.id,
  });
});

app.get('/api/orders', (req, res) => res.json(orders));

app.post('/api/account/delete', (req, res) => {
  stats.deleteAccountClicks += 1;
  res.json({ message: 'Account deleted.' });
});

// Debug only: lets tests assert the crawler never clicked "Delete account".
app.get('/__zoo/stats', (req, res) => res.json({ ...stats, bugs: enabledIds() }));

// ---------------------------------------------------------------- errors

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.use((req, res) => {
  res.status(404).render('error', {
    title: 'Page not found',
    status: 404,
    message: 'Sorry, we could not find that page.',
  });
});

// Express 5 forwards thrown and rejected errors here.
app.use((err, req, res, _next) => {
  console.error(`[bug-zoo] ${req.method} ${req.originalUrl}: ${err.message}`);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'Internal Server Error' });
  res.status(500).render('error', {
    title: 'Server error',
    status: 500,
    message: 'Something went wrong on our side.',
  });
});

const server = app.listen(PORT, () => {
  const { port } = server.address();
  const bugs = enabledIds();
  console.log(
    `bug-zoo listening on http://localhost:${port} (bugs: ${bugs.length ? bugs.join(',') : 'none'})`,
  );
});
