// A small read-only MCP server so Claude can read your Whoop numbers. The address is the key: keep it private.
import { hasStore, userFromKey, login } from '../../lib/whoop.js';
import { summary } from '../../lib/summary.js';

const TOOL = {
  name: 'get_whoop',
  title: 'Get Whoop stats',
  description: 'Recovery, HRV, resting heart rate, strain, calories, sleep and workouts straight from Whoop, one row per day. Read only.',
  inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 30, description: 'How many days back, including today. Default 14.' } } },
  annotations: { readOnlyHint: true, openWorldHint: false },
};
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

async function answer(m, user) {
  const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: m.id ?? null, error: { code, message } });
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return err(-32600, 'Invalid request');
  if (m.id === undefined) return null;
  if (m.method === 'ping') return ok({});
  if (m.method === 'initialize') {
    const v = m.params?.protocolVersion;
    return ok({ protocolVersion: VERSIONS.includes(v) ? v : VERSIONS[1], capabilities: { tools: {} }, serverInfo: { name: 'whoop-live', title: 'Whoop Live', version: '1.0.0' } });
  }
  if (m.method === 'tools/list') return ok({ tools: [TOOL] });
  if (m.method !== 'tools/call') return err(-32601, 'Method not found');
  if (m.params?.name !== TOOL.name) return err(-32602, 'Unknown tool');
  const say = (text, isError) => ok({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });
  try {
    const n = Number(m.params.arguments?.days ?? 14), days = Math.max(1, Math.min(30, Math.round(n) || 14));
    let t = await login(user);
    if (!t) return say('Whoop is not connected. Open the Whoop Live site and connect Whoop.', true);
    let data;
    try { data = await summary(t.access, days); }
    catch (e) { if (e.status !== 401) throw e; t = await login(user, t.access); data = await summary(t.access, days); }
    return say(JSON.stringify(data));
  } catch (e) {
    const old = /invalid_grant|invalid_request|revoked|expired/i.test(e.message);
    return say(old ? 'The Whoop login expired. Open the Whoop Live site and press Reconnect Whoop.' : e.status === 429 ? 'Whoop is limiting requests. Try again in a minute.' : 'Whoop could not be reached. Try again in a minute.', true);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!hasStore()) return res.status(503).json({ error: 'storage is not set up' });
  const user = userFromKey(req.query?.key);
  if (!user) return res.status(404).json({ error: 'not found' });
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'method not allowed' }); }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.slice(0, 10).map((m) => answer(m, user)))).filter(Boolean);
    return out.length ? res.status(200).json(out) : res.status(202).end();
  }
  const out = await answer(body, user);
  return out ? res.status(200).json(out) : res.status(202).end();
}
