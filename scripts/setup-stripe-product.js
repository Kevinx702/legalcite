#!/usr/bin/env node
// One-time: create the LegalCite Pro product + monthly price in Stripe.
// Run with the TEST secret key in env, then put the printed price id into
// STRIPE_PRICE_ID (Vercel env). Idempotent-ish: re-run creates a new price, so
// run once. Usage: STRIPE_SECRET_KEY=sk_test_... node scripts/setup-stripe-product.js
const key = process.env.STRIPE_SECRET_KEY;
if (!key) { console.error('Set STRIPE_SECRET_KEY (use the sk_test_ key).'); process.exit(1); }
if (!key.startsWith('sk_test_')) {
  console.error('Refusing to run against a non-test key. This setup script is test-mode only.'); process.exit(1);
}
const Stripe = require('stripe');
const s = new Stripe(key, { apiVersion: '2024-06-20' });
(async () => {
  const product = await s.products.create({
    name: 'LegalCite Pro',
    description: 'Pro tier — 2,000 citation-verification checks/day. Flag fake/hallucinated legal case cites against real court records.',
  });
  const price = await s.prices.create({
    product: product.id,
    unit_amount: 1900, // $19.00/mo
    currency: 'usd',
    recurring: { interval: 'month' },
  });
  console.log('Product:', product.id);
  console.log('Price  :', price.id);
  console.log('\n→ Set STRIPE_PRICE_ID=' + price.id + ' in the legalcite Vercel project env.');
})().catch((e) => { console.error('stripe setup failed:', e.message); process.exit(1); });
