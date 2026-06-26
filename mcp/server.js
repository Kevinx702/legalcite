#!/usr/bin/env node
// LegalCite MCP server — exposes one tool, `verify_citations`, that any MCP
// client (Claude, Cursor, Codex) can install to check legal case citations in
// AI-drafted text against real court records and flag hallucinated/fake cites.
// Thin stdio client over the hosted API (CourtListener under the hood).
//
// Config (in the client's MCP settings):
//   command: npx, args: ["-y", "legalcite-mcp"]   (after npm publish)
//   or       command: node, args: ["/path/to/legalcite/mcp/server.js"]
//   env: LEGALCITE_API_KEY (optional, Pro tier), LEGALCITE_BASE (optional)

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');

const BASE = process.env.LEGALCITE_BASE || 'https://legalcite-one.vercel.app';
const API_KEY = process.env.LEGALCITE_API_KEY || null;

const server = new McpServer({ name: 'legalcite', version: '0.1.0' });

server.tool(
  'verify_citations',
  'Verify legal case citations against real court records, and flag hallucinated/fake or ' +
    'misattributed cites. Pass any text (a paragraph, a brief, an AI-drafted legal answer) and ' +
    'it detects every case citation (e.g. "410 U.S. 113") and checks each against CourtListener: ' +
    'verdict "real" (case exists & name matches), "not-found" (no such case — likely fabricated), ' +
    'or "mismatch" (citation is real but the case name in the text is wrong). ALWAYS run this before ' +
    'relying on or filing any AI-generated legal citation. Verifies existence/metadata only, not ' +
    'legal correctness; not legal advice.',
  {
    text: z.string().describe('text containing one or more legal citations to verify, e.g. a paragraph from a brief or "410 U.S. 113"'),
  },
  async ({ text }) => {
    const u = new URL(BASE + '/api/verify');
    u.searchParams.set('text', text);
    const headers = { 'User-Agent': 'LegalCite-MCP/0.1' };
    if (API_KEY) headers['X-API-Key'] = API_KEY;
    let r, body;
    try {
      r = await fetch(u, { headers });
      body = await r.json();
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `LegalCite request failed: ${e.message}` }] };
    }
    if (!r.ok) {
      return { isError: true, content: [{ type: 'text', text: `LegalCite error ${r.status}: ${body.detail || body.error || 'unknown'}` }] };
    }
    const s = body.summary || {};
    const lines = [
      `Checked ${body.count} citation(s): ${s.real || 0} real, ${s.not_found || 0} not-found (likely fake), ${s.mismatch || 0} name-mismatch.`,
      '',
    ];
    for (const c of body.citations || []) {
      const tag = c.verdict.toUpperCase();
      if (c.verdict === 'real') lines.push(`✅ ${tag}: ${c.citation} — ${c.case_name || ''}${c.url ? ' (' + c.url + ')' : ''}`);
      else if (c.verdict === 'mismatch') lines.push(`⚠️ ${tag}: ${c.citation} resolves to "${c.case_name}", but the text calls it "${c.case_name_in_text}". Wrong case name.`);
      else if (c.verdict === 'not-found') lines.push(`❌ ${tag}: ${c.citation} — no such case in CourtListener. Likely hallucinated; do not rely on it.`);
      else lines.push(`• ${tag}: ${c.citation}${c.note ? ' — ' + c.note : ''}`);
    }
    lines.push('', body.disclaimer || '');
    return {
      content: [
        { type: 'text', text: lines.join('\n') },
        { type: 'text', text: '```json\n' + JSON.stringify(body.citations || [], null, 2) + '\n```' },
      ],
    };
  }
);

(async () => {
  const transport = new StdioServerTransport();
  await server.connect(transport);
})().catch((e) => { console.error('legalcite-mcp failed:', e.message); process.exit(1); });
