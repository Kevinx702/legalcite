// LegalCite core — verify legal case citations against real court records.
//
// Two resolution paths, same output shape:
//   1. TOKEN path (COURTLISTENER_TOKEN set): POST CourtListener's citation-lookup
//      endpoint, which uses Eyecite to extract every citation from free text and
//      resolves each against ~10M opinions — rich metadata, best accuracy.
//   2. TOKEN-FREE fallback (default): a reporter-aware regex extracts citations,
//      then each is resolved via CourtListener's public /c/{reporter}/{vol}/{page}/
//      citation finder, which redirects to /opinion/<id>/<slug>/ when the case is
//      real and 404s when it is not. No auth, free, precise on exist/not-exist.
//
// It NEVER fabricates: a citation that does not resolve is reported "not-found",
// never invented. This is a citation-existence/metadata checker, not legal advice.

const CL = 'https://www.courtlistener.com';

class VerifyError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

// --- Reporter table (high-frequency federal + regional reporters; the slots
// where hallucinated cites concentrate). Keys are normalized reporter strings as
// they appear in citations; used to build the extraction regex. ---
const REPORTERS = [
  'U.S.', 'S. Ct.', 'L. Ed. 2d', 'L. Ed.',
  'F.4th', 'F.3d', 'F.2d', 'F. Supp. 3d', 'F. Supp. 2d', 'F. Supp.', 'F.', 'F.R.D.', "Fed. Cl.", 'B.R.',
  'A.3d', 'A.2d', 'A.', 'P.3d', 'P.2d', 'P.', 'N.E.3d', 'N.E.2d', 'N.E.',
  'N.W.2d', 'N.W.', 'S.E.2d', 'S.E.', 'S.W.3d', 'S.W.2d', 'S.W.', 'So. 3d', 'So. 2d', 'So.',
  'Cal. Rptr. 3d', 'Cal. Rptr. 2d', 'Cal. Rptr.', 'N.Y.S.3d', 'N.Y.S.2d', 'N.Y.2d', 'N.Y.',
];
// Escape + sort by length desc so "F.3d" wins over "F." during alternation.
const REPORTER_ALT = REPORTERS
  .slice()
  .sort((a, b) => b.length - a.length)
  .map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\.\s+/g, '\\.\\s*').replace(/\s+/g, '\\s*'))
  .join('|');
// volume  REPORTER  page  — case-sensitive reporter, 1-4 digit volume, 1-5 digit page.
const CITE_RE = new RegExp(`\\b(\\d{1,4})\\s+(${REPORTER_ALT})\\s+(\\d{1,6})\\b`, 'g');
// Optional "Party v. Party" immediately preceding a citation (lets us flag a real
// reporter slot paired with a wrong/invented case name). Party names are runs of
// Capitalized words (lowercase connectors of/the/and/& allowed) ending at "v.".
const PARTY = "[A-Z][A-Za-z.''&\\-]*(?:\\s+(?:of|the|and|&|[A-Z][A-Za-z.''&\\-]*)){0,5}";
const NAME_RE = new RegExp(`(${PARTY}\\s+v\\.?\\s+${PARTY})[,;]?\\s*$`);

function deslug(slug) {
  // "roe-v-wade" -> "Roe v. Wade" (best-effort, from the canonical URL slug)
  return slug
    .split('-')
    .map((w) => (w === 'v' ? 'v.' : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

function normName(s) {
  return (s || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(in re|ex parte|estate of|the|of|et al|inc|llc|co|corp|company)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
// Do the party surnames in the user's text overlap the real case name?
function namesAgree(textName, realName) {
  if (!textName || !realName) return null; // unknown
  const a = new Set(normName(textName).split(' ').filter((w) => w.length > 2));
  const b = new Set(normName(realName).split(' ').filter((w) => w.length > 2));
  if (!a.size || !b.size) return null;
  for (const w of a) if (b.has(w)) return true;
  return false;
}

// Extract [{citation, volume, reporter, page, nameInText, index}] from free text.
function extractCitations(text) {
  const out = [];
  const seen = new Set();
  let m;
  CITE_RE.lastIndex = 0;
  while ((m = CITE_RE.exec(text)) !== null) {
    const [full, volume, reporter, page] = m;
    const citation = `${volume} ${reporter.replace(/\s+/g, ' ')} ${page}`;
    const before = text.slice(Math.max(0, m.index - 80), m.index);
    const nm = before.match(NAME_RE);
    // strip a leading citation signal / connector that leaked into the capture
    const nameInText = nm
      ? nm[1].trim().replace(/^(?:see(?:\s+also)?|also|accord|citing|cf|but\s+see|in|and|the\s+court\s+in|quoting|e\.?g\.?)\s+/i, '').trim()
      : null;
    // Dedup on citation + claimed-name so the SAME reporter slot cited with two
    // different case names (a classic mismatch) yields two checks, not one.
    const key = (citation + '|' + (nameInText || '')).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      citation,
      volume: Number(volume),
      reporter: reporter.replace(/\s+/g, ' ').trim(),
      page: Number(page),
      nameInText,
      index: m.index,
    });
  }
  return out;
}

// Map a reporter string to the CourtListener /c/ slug segment (it normalizes
// internally, but we URL-encode the canonical reporter and let CL redirect).
function finderUrl(reporter, volume, page) {
  return `${CL}/c/${encodeURIComponent(reporter)}/${volume}/${page}/`;
}

// TOKEN-FREE resolver: hit the /c/ citation finder.
//   → redirects to /opinion/<id>/<slug>/  ⇒ single real case.
//   → HTTP 300 (Multiple Choices) at /c/…  ⇒ real citation, multiple matching cases.
//   → HTTP 404 at /c/…                      ⇒ no such case (not found / fabricated).
const UA = 'Mozilla/5.0 (compatible; LegalCite/0.1; +https://legalcite-one.vercel.app)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function resolveViaFinder(cite, attempt = 0) {
  let res;
  const finder = finderUrl(cite.reporter, cite.volume, cite.page);
  try {
    res = await fetch(finder, {
      headers: { 'User-Agent': UA, Accept: 'text/html' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    if (attempt < 2) { await sleep(400 * (attempt + 1)); return resolveViaFinder(cite, attempt + 1); }
    throw new VerifyError(`CourtListener request failed: ${e.message}`, 502);
  }
  // 429/403/503 = rate-limit / bot-challenge → back off and retry before giving up.
  if ([403, 429, 502, 503].includes(res.status) && attempt < 2) {
    await sleep(500 * (attempt + 1));
    return resolveViaFinder(cite, attempt + 1);
  }
  const finalUrl = res.url || '';
  const m = finalUrl.match(/\/opinion\/(\d+)\/([^/]+)\/?/);
  if (m) {
    return { resolves: true, ambiguous: false, case_name: deslug(m[2]), opinion_id: Number(m[1]), url: finalUrl, court: null, year: null };
  }
  if (res.status === 300) {
    // citation exists but maps to multiple cases — real, not fabricated.
    return { resolves: true, ambiguous: true, case_name: null, url: finder, court: null, year: null };
  }
  return { resolves: false, ambiguous: false, url: finder, case_name: null };
}

function verdictFor(resolved, cite) {
  if (!resolved.resolves) return 'not-found';
  if (resolved.ambiguous) return 'ambiguous';
  const agree = namesAgree(cite.nameInText, resolved.case_name);
  return agree === false ? 'mismatch' : 'real';
}

// Best-effort persistent cache (Redis via store); fail-open when absent.
let _store = null;
function store() {
  if (_store === null) { try { _store = require('./store'); } catch (_) { _store = false; } }
  return _store || null;
}

// TOKEN-FREE end-to-end: extract, then resolve each distinct citation once
// (in-call Map + persistent Redis cache), spacing requests to respect CL limits.
async function verifyTextViaFinder(text, { max = 25 } = {}) {
  const cites = extractCitations(text).slice(0, max);
  const results = [];
  const cache = new Map(); // resolve each distinct citation once per request
  const st = store();
  let networkCalls = 0;
  for (const c of cites) {
    let r;
    if (cache.has(c.citation)) {
      r = cache.get(c.citation);
    } else {
      // persistent cache hit?
      let cached = null;
      if (st) { try { const j = await st.cacheGet(c.citation); if (j) cached = JSON.parse(j); } catch (_) {} }
      if (cached) {
        r = cached;
      } else {
        if (networkCalls > 0) await sleep(120); // space bursts
        try { r = await resolveViaFinder(c); }
        catch (e) { r = { resolves: null, error: e.message, case_name: null, url: null }; }
        networkCalls++;
        if (st && r.resolves !== null) { try { await st.cacheSet(c.citation, JSON.stringify(r)); } catch (_) {} }
      }
      cache.set(c.citation, r);
    }
    results.push({
      citation: c.citation,
      verdict: r.resolves === null ? 'error' : verdictFor(r, c),
      resolves: r.resolves,
      case_name: r.case_name,
      case_name_in_text: c.nameInText,
      court: r.court || null,
      year: r.year || null,
      url: r.url || null,
      ...(r.ambiguous ? { note: 'citation exists but matches multiple cases — verify which one' } : {}),
      ...(r.error ? { error: r.error } : {}),
    });
  }
  return results;
}

// TOKEN path: CourtListener citation-lookup (Eyecite extraction + resolution).
async function verifyTextViaToken(text, token, { max = 50 } = {}) {
  let res;
  try {
    const body = new URLSearchParams({ text });
    res = await fetch(`${CL}/api/rest/v4/citation-lookup/`, {
      method: 'POST',
      headers: {
        Authorization: `Token ${token}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'LegalCite/0.1',
      },
      body,
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new VerifyError(`CourtListener citation-lookup failed: ${e.message}`, 502);
  }
  if (res.status === 401 || res.status === 403) throw new VerifyError('CourtListener token rejected', 502);
  if (!res.ok) throw new VerifyError(`CourtListener returned HTTP ${res.status}`, res.status === 429 ? 429 : 502);
  const arr = await res.json();
  const results = [];
  for (const item of (Array.isArray(arr) ? arr : []).slice(0, max)) {
    const cluster = (item.clusters && item.clusters[0]) || null;
    const resolves = item.status === 200 && !!cluster;
    const realName = cluster ? cluster.case_name : null;
    const cite = { nameInText: null }; // citation-lookup doesn't return the surrounding name; name-match handled in finder path
    const url = cluster && cluster.absolute_url ? CL + cluster.absolute_url : null;
    let year = null;
    if (cluster && cluster.date_filed) year = Number(String(cluster.date_filed).slice(0, 4)) || null;
    results.push({
      citation: item.citation,
      verdict: item.status === 200 && cluster ? 'real' : item.status === 300 ? 'ambiguous' : 'not-found',
      resolves,
      case_name: realName,
      case_name_in_text: null,
      court: (cluster && cluster.court) || null,
      year,
      url,
      ...(item.status === 300 ? { note: 'multiple cases match this citation' } : {}),
    });
  }
  return results;
}

const DISCLAIMER =
  'LegalCite verifies whether a citation exists in public court records (CourtListener) ' +
  'and returns its metadata. It does not assess legal correctness, holdings, or good-law ' +
  'status, and is not legal advice.';

/**
 * verifyCitations — the one function the API + MCP both call.
 * @param {string} text  free text OR a single citation like "410 U.S. 113"
 * @returns {Promise<{input, count, summary, citations, disclaimer, source}>}
 */
async function verifyCitations(text, { token = process.env.COURTLISTENER_TOKEN || null } = {}) {
  if (!text || !String(text).trim()) throw new VerifyError('text is required', 400);
  const input = String(text).trim();
  let citations;
  let source;
  if (token) {
    try { citations = await verifyTextViaToken(input, token); source = 'courtlistener-citation-lookup'; }
    catch (e) { citations = await verifyTextViaFinder(input); source = 'courtlistener-finder (token path failed: ' + e.message + ')'; }
  } else {
    citations = await verifyTextViaFinder(input);
    source = 'courtlistener-finder';
  }
  const summary = {
    total: citations.length,
    real: citations.filter((c) => c.verdict === 'real').length,
    not_found: citations.filter((c) => c.verdict === 'not-found').length,
    mismatch: citations.filter((c) => c.verdict === 'mismatch').length,
    other: citations.filter((c) => !['real', 'not-found', 'mismatch'].includes(c.verdict)).length,
  };
  return { input, count: citations.length, summary, citations, disclaimer: DISCLAIMER, source };
}

module.exports = { verifyCitations, extractCitations, VerifyError, DISCLAIMER };
