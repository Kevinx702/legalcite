# LegalCite — launch & registry listings

**Live:** https://legalcite-one.vercel.app · **API:** `/api/verify` · **MCP:** `legalcite-mcp` (npm, after Kevin publishes)

## One-liner
Stop your AI from citing fake cases. LegalCite checks every case citation in AI-drafted legal text against real court records (CourtListener) and flags hallucinated/fake or misattributed cites. REST API + MCP server. Free 20/day; Pro $19/mo.

## What's live now (MVP, verified)
- `GET/POST /api/verify?text=…` — detects citations, returns per-cite verdict **real / not-found / mismatch / ambiguous** with the real case name + CourtListener URL.
- Landing page with a working try-it box, SoftwareApplication + FAQPage schema, llms.txt.
- MCP server (`verify_citations(text)`) — works via `node mcp/server.js` and `npx legalcite-mcp` once published.
- Verified live test (real vs fake vs mismatch): Roe v. Wade 410 U.S. 113 → real; Brown 347 U.S. 483 → real; Obergefell 576 U.S. 644 → real; Gideon 372 U.S. 335 → ambiguous (real, multiple matches); 999 U.S. 9999 → not-found; 888 F.3d 77777 → not-found; "Acme Corp. v. Smith, 347 U.S. 483" → mismatch.

## Account-gated (Kevin only)
1. **npm publish** `legalcite-mcp` — `cd ~/legalcite/mcp && npm publish` (after `npm login`). Then `npx legalcite-mcp` works for everyone.
2. **CourtListener token (free, recommended)** — register at https://www.courtlistener.com/profile/ → copy the API token → set `COURTLISTENER_TOKEN` in the Vercel `legalcite` project env. Upgrades resolution to the citation-lookup endpoint (one request per check, richer metadata, higher rate limits — removes the anonymous burst-throttling risk).
3. **Upstash Redis (optional)** — set `REDIS_URL` to enable the hard daily quota + result caching.
4. **Stripe** — `STRIPE_SECRET_KEY` (test first), run `npm run setup:stripe` → set `STRIPE_PRICE_ID`, add webhook → `STRIPE_WEBHOOK_SECRET`. Kevin places the LIVE key at go-live; agents never hold it.
5. **GitHub repo** — `Kevinx702/legalcite` (referenced in server.json). Create + push when ready; required for the MCP registries below.

## Registry / directory submissions (Cowork)
- MCP Registry (official): `~/go/bin/publisher publish` with `server.json` (after Kevin's `publisher login github`).
- mcp.so/submit · pulsemcp.com · smithery.ai/new · glama.ai — form-based, need the GitHub repo + npm package.
- Directory blurb: use the one-liner above; category "legal / verification / fact-checking."

## Launch posts (Kevin)
- HN "Show HN: LegalCite — stop your AI from citing fake cases (free API + MCP)."
- r/LawFirm, r/Lexington (legal tech), legal-AI Slack/Discord communities.
- Angle: the sanctioned-lawyer pain (fake AI cites in filed briefs) + free tier, no signup.

## Disclaimer (keep on every surface)
Not legal advice — verifies citation existence/metadata only, not legal correctness or good-law status.
