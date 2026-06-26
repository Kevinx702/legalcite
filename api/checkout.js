// POST /api/checkout  → { url } : a hosted Stripe Checkout Session for the Pro
// plan. The charge happens on Stripe's hosted page (no card data touches us).
// Returns 503 until STRIPE_SECRET_KEY + STRIPE_PRICE_ID are configured.

const { stripe } = require('../lib/stripe');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });

  const s = stripe();
  const priceId = process.env.STRIPE_PRICE_ID;
  if (!s || !priceId) {
    return res.status(503).json({ error: 'billing_not_enabled', detail: 'Pro checkout is not yet configured.' });
  }

  const base = `https://${req.headers.host}`;
  try {
    const session = await s.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      allow_promotion_codes: true,
      success_url: `${base}/success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/pricing.html`,
    });
    return res.status(200).json({ url: session.url });
  } catch (e) {
    return res.status(502).json({ error: 'stripe_error', detail: e.message });
  }
};
