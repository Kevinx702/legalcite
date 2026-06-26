// GET /api/health — liveness + CourtListener upstream check.
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const out = { status: 'ok', service: 'legalcite', ts: new Date().toISOString() };
  out.mode = process.env.COURTLISTENER_TOKEN ? 'citation-lookup (token)' : 'finder (token-free)';
  try {
    const r = await fetch('https://www.courtlistener.com/c/U.S./410/113/', {
      headers: { 'User-Agent': 'LegalCite/0.1' },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    out.courtlistener = /\/opinion\/\d+\//.test(r.url || '') ? 'reachable' : `unexpected (${r.status})`;
  } catch (e) {
    out.courtlistener = 'unreachable';
    out.status = 'degraded';
  }
  res.status(out.status === 'ok' ? 200 : 503).json(out);
};
