// Renews the Whoop login. With storage set up, the site and Claude share one login, so they never cancel each other's token.
import { hasStore, userFromRefresh, login, whoopRefresh, whoopUser, save } from '../lib/whoop.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const refresh = body && body.refresh_token;
  if (!refresh) return res.status(400).json({ error: 'refresh_token required' });
  if (!process.env.WHOOP_CLIENT_ID || !process.env.WHOOP_CLIENT_SECRET) return res.status(500).json({ error: 'server not configured' });
  try {
    if (hasStore()) {
      const id = await userFromRefresh(refresh).catch(() => null);
      const t = id ? await login(id) : null;
      if (t) return res.status(200).json({ access_token: t.access, refresh_token: t.refresh, expires_in: Math.max(60, Math.floor((t.expires - Date.now()) / 1000)) });
    }
    const j = await whoopRefresh(refresh);
    if (hasStore()) try { await save(await whoopUser(j.access_token), { ...j, refresh_token: j.refresh_token || refresh }); } catch {}
    return res.status(200).json(j);
  } catch (e) {
    return res.status(500).json({ error: e.message || String(e) });
  }
}
