// POST /api/stripe-webhook — Stripe signs every event; we verify the signature,
// and on a completed checkout we provision a Pro API key and store it for the
// success page to retrieve. Needs STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET.
//
// Raw body is required for signature verification, so bodyParser is disabled.

const { stripe } = require('../lib/stripe');
const { createApiKey, client } = require('../lib/store');

module.exports.config = { api: { bodyParser: false } };

function rawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const s = stripe();
  const whSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!s || !whSecret) return res.status(503).json({ error: 'billing_not_enabled' });

  let event;
  try {
    const buf = await rawBody(req);
    event = s.webhooks.constructEvent(buf, req.headers['stripe-signature'], whSecret);
  } catch (e) {
    return res.status(400).json({ error: 'signature_verification_failed', detail: e.message });
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const email = (session.customer_details && session.customer_details.email) || session.customer_email || null;
      const key = await createApiKey({ tier: 'pro', email, stripeCustomer: session.customer || null });
      const c = await client();
      // success page looks this up by session id (10-min TTL, single retrieval window)
      await c.set(`legalcite:session:${session.id}`, key, { EX: 600 });
    }
    // (subscription.deleted → revoke could be added later)
    return res.status(200).json({ received: true });
  } catch (e) {
    // 200 so Stripe doesn't hammer retries on our internal error; logged for us
    console.error('[stripe-webhook] provisioning error:', e.message);
    return res.status(200).json({ received: true, provisioning: 'deferred' });
  }
};
