// GET /api/key?session_id=cs_... → { api_key } : one-time retrieval of the Pro
// key minted by the webhook, for the post-checkout success page.
const { client } = require('../lib/store');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const sid = (req.query && (req.query.session_id || req.query.sid) || '').toString();
  if (!sid) return res.status(400).json({ error: 'missing_session_id' });
  try {
    const c = await client();
    const key = await c.get(`legalcite:session:${sid}`);
    if (!key) return res.status(404).json({ error: 'not_found', detail: 'Key not ready or already retrieved. Check your email or contact support.' });
    return res.status(200).json({ api_key: key, tier: 'pro' });
  } catch (e) {
    return res.status(502).json({ error: 'store_error', detail: e.message });
  }
};
