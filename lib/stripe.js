// Lazy Stripe client. Returns null when STRIPE_SECRET_KEY is unset so the app
// deploys + runs healthily before billing is enabled (test key saved by Kevin).
let _stripe = null;
function stripe() {
  if (_stripe) return _stripe;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  // require lazily so a missing dep never breaks the read API
  const Stripe = require('stripe');
  _stripe = new Stripe(key, { apiVersion: '2024-06-20' });
  return _stripe;
}
module.exports = { stripe };
