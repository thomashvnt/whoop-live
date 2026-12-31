// Gives the signed-in Whoop user their private Claude address (GET), or forgets the saved login (DELETE).
import { hasStore, whoopUser, connectorKey, forget } from '../lib/whoop.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'DELETE') return res.status(405).json({ error: 'method not allowed' });
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return res.status(401).json({ error: 'missing bearer token' });
  if (!hasStore()) return res.status(503).json({ error: 'storage is not set up' });
  let id;
  try { id = await whoopUser(auth.slice(7)); } catch { return res.status(401).json({ error: 'Whoop did not accept this login' }); }
  if (req.method === 'DELETE') { await forget(id); return res.status(200).json({ ok: true }); }
  return res.status(200).json({ url: 'https://' + req.headers.host + '/api/mcp/' + connectorKey(id) });
}
