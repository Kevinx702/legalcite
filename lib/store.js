// LegalCite store — API keys + daily quota, backed by Upstash Redis (REDIS_URL).
// Keys are namespaced `legalcite:` so a shared Redis instance is safe. Quota
// counters expire at end of UTC day. Fails OPEN when Redis is absent so the MVP
// runs (free tier) before Upstash is provisioned. One verify call = 1 unit.

const { createClient } = require('redis');

const TIERS = {
  free: { dailyLimit: 20, label: 'free' },   // 20 checks/day by IP (spec)
  pro: { dailyLimit: 2000, label: 'pro' },   // Pro by API key
};

let _client = null;
let _connecting = null;

async function client() {
  if (_client && _client.isOpen) return _client;
  if (_connecting) return _connecting;
  const url = process.env.REDIS_URL;
  if (!url) throw new Error('REDIS_URL not configured');
  const c = createClient({ url, socket: { connectTimeout: 5000, reconnectStrategy: (r) => (r > 3 ? false : 200) } });
  c.on('error', () => {});
  _connecting = c.connect().then(() => { _client = c; _connecting = null; return c; });
  return _connecting;
}

function todayUTC() { return new Date().toISOString().slice(0, 10); }
function secondsUntilEODUTC() {
  const now = new Date();
  const eod = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return Math.max(60, Math.ceil((eod - now) / 1000));
}

async function resolveIdentity({ apiKey, ip }) {
  if (apiKey) {
    try {
      const c = await client();
      const rec = await c.hGetAll(`legalcite:key:${apiKey}`);
      if (rec && rec.tier && rec.status !== 'revoked') {
        return { id: `key:${apiKey}`, tier: rec.tier in TIERS ? rec.tier : 'pro', authed: true };
      }
    } catch (_) { /* fall through to free on store error */ }
    return { id: 'badkey', tier: 'free', authed: false, invalidKey: true };
  }
  return { id: `ip:${ip || 'unknown'}`, tier: 'free', authed: false };
}

async function checkAndConsume(identity) {
  const tier = TIERS[identity.tier] || TIERS.free;
  const k = `legalcite:quota:${identity.id}:${todayUTC()}`;
  try {
    const c = await client();
    const used = await c.incr(k);
    if (used === 1) await c.expire(k, secondsUntilEODUTC());
    return {
      allowed: used <= tier.dailyLimit,
      limit: tier.dailyLimit,
      used,
      remaining: Math.max(0, tier.dailyLimit - used),
      resetInSeconds: secondsUntilEODUTC(),
    };
  } catch (_) {
    // Store unavailable → fail OPEN for the free read API; never grant pro limits.
    return { allowed: true, limit: tier.dailyLimit, used: 0, remaining: tier.dailyLimit, resetInSeconds: secondsUntilEODUTC(), degraded: true };
  }
}

// Lightweight cache for CourtListener resolutions (respect their rate limits).
async function cacheGet(citation) {
  try { const c = await client(); return await c.get(`legalcite:cite:${citation.toLowerCase()}`); }
  catch (_) { return null; }
}
async function cacheSet(citation, json, ttl = 60 * 60 * 24 * 30) {
  try { const c = await client(); await c.set(`legalcite:cite:${citation.toLowerCase()}`, json, { EX: ttl }); }
  catch (_) { /* best-effort */ }
}

async function createApiKey({ tier = 'pro', email = null, stripeCustomer = null }) {
  const key = 'lk_' + require('crypto').randomBytes(24).toString('hex');
  const c = await client();
  await c.hSet(`legalcite:key:${key}`, {
    tier, status: 'active', email: email || '', stripe_customer: stripeCustomer || '',
    created: new Date().toISOString(),
  });
  if (email) await c.set(`legalcite:email:${email}`, key);
  return key;
}

module.exports = { TIERS, resolveIdentity, checkAndConsume, createApiKey, cacheGet, cacheSet, client };
