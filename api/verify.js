// GET  /api/verify?text=<paragraph>   (or ?citation="410 U.S. 113")
// POST /api/verify   { text }
// Detects legal case citations in the text and checks each against real court
// records (CourtListener). Free tier rate-limited by IP; X-API-Key for Pro.
// Returns per-citation { citation, verdict: real|not-found|mismatch, case_name, url }.

const { verifyCitations, VerifyError } = require('../lib/verify');
const { resolveIdentity, checkAndConsume } = require('../lib/store');

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return xff.split(',')[0].trim();
  return req.headers['x-real-ip'] || (req.socket && req.socket.remoteAddress) || 'unknown';
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return await new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });

  const q = req.query || {};
  let text = (q.text || q.citation || q.q || '').toString();
  if (req.method === 'POST') {
    const body = await readBody(req);
    text = (body.text || body.citation || text || '').toString();
  }
  if (!text.trim()) {
    return res.status(400).json({ error: 'missing_text', detail: 'pass ?text=<paragraph> or ?citation="410 U.S. 113"' });
  }

  const apiKey = (req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || q.key || '').toString().trim() || null;
  const identity = await resolveIdentity({ apiKey, ip: clientIp(req) });
  const quota = await checkAndConsume(identity);
  res.setHeader('X-RateLimit-Limit', String(quota.limit));
  res.setHeader('X-RateLimit-Remaining', String(quota.remaining));
  res.setHeader('X-RateLimit-Reset', String(quota.resetInSeconds));
  res.setHeader('X-LegalCite-Tier', identity.tier);
  if (!quota.allowed) {
    res.setHeader('Retry-After', String(quota.resetInSeconds));
    return res.status(429).json({
      error: 'quota_exceeded',
      tier: identity.tier,
      limit: quota.limit,
      detail: identity.tier === 'free'
        ? `Free tier is ${quota.limit} checks/day. Upgrade to Pro for higher limits.`
        : `Daily limit of ${quota.limit} reached. Resets in ${Math.ceil(quota.resetInSeconds / 3600)}h.`,
      upgrade_url: '/pricing.html',
    });
  }

  try {
    const result = await verifyCitations(text);
    res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=604800');
    return res.status(200).json({ ...result, tier: identity.tier });
  } catch (e) {
    if (e instanceof VerifyError) {
      const status = e.status === 429 ? 429 : e.status === 400 ? 400 : 502;
      return res.status(status).json({ error: 'verify_error', detail: e.message });
    }
    return res.status(500).json({ error: 'internal_error', detail: e.message });
  }
};
