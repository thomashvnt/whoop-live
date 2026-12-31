// Shared helpers: encrypted token storage (Upstash Redis over REST), one refresh at a time, Whoop reads.
import crypto from 'node:crypto';

const env = process.env;
const TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token';
const API = 'https://api.prod.whoop.com/developer';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const derive = (label) => crypto.createHmac('sha256', env.WHOOP_CLIENT_SECRET || '').update(label).digest();

const redisUrl = () => env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
const redisToken = () => env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
export const hasStore = () => !!(redisUrl() && redisToken() && env.WHOOP_CLIENT_SECRET);

async function redis(...cmd) {
  const r = await fetch(redisUrl(), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + redisToken(), 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('storage error');
  return j.result;
}

// Tokens are encrypted before they are stored. The key comes from the client secret, which stays in Vercel.
function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', derive('token-store-v1'), iv);
  const body = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function open(text) {
  const b = Buffer.from(text, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', derive('token-store-v1'), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

// The connector address holds the Whoop user id and a signature, so nobody can guess it.
export const connectorKey = (userId) => userId + '.' + derive('mcp-v1:' + userId).toString('hex');
export function userFromKey(key) {
  const id = String(key || '').split('.')[0];
  if (!/^\d+$/.test(id)) return null;
  const a = Buffer.from(String(key)), b = Buffer.from(connectorKey(id));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? id : null;
}

export async function whoopGet(access, path, params) {
  const qs = params ? '?' + new URLSearchParams(params) : '';
  const go = (v) => fetch(API + v + path + qs, { headers: { Authorization: 'Bearer ' + access, Accept: 'application/json' } });
  let r = await go('/v2');
  if (r.status === 404) r = await go('/v1');
  if (!r.ok) throw Object.assign(new Error('Whoop returned ' + r.status), { status: r.status });
  return r.json();
}
export const whoopUser = async (access) => String((await whoopGet(access, '/user/profile/basic')).user_id);

export async function whoopRefresh(refresh) {
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: env.WHOOP_CLIENT_ID, client_secret: env.WHOOP_CLIENT_SECRET, scope: 'offline' }),
  });
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error('refresh failed: ' + text), { status: r.status });
  return JSON.parse(text);
}

const load = async (id) => { const t = await redis('GET', 'whoop:user:' + id); return t ? open(t) : null; };
export async function save(id, tok) {
  const rec = { access: tok.access_token, refresh: tok.refresh_token, expires: Date.now() + (tok.expires_in || 3600) * 1000 };
  await redis('SET', 'whoop:user:' + id, seal(rec));
  // Whoop swaps the refresh token on every use. Remember which login each one belonged to, so an older copy still finds it.
  if (rec.refresh) await redis('SET', 'whoop:rt:' + sha(rec.refresh), id, 'EX', 60 * 86400);
  return rec;
}
export const forget = (id) => redis('DEL', 'whoop:user:' + id);
export const userFromRefresh = (rt) => redis('GET', 'whoop:rt:' + sha(rt));

// A working login for this user, refreshed under a lock so the site and Claude never race each other.
export async function login(id, force) {
  for (let i = 0; i < 12; i++) {
    const rec = await load(id);
    if (!rec) return null;
    if (rec.expires > Date.now() + 5 * 60e3 && rec.access !== force) return rec;
    const me = crypto.randomUUID();
    if (await redis('SET', 'whoop:lock:' + id, me, 'NX', 'EX', 15)) {
      try {
        const now = await load(id);
        if (!now) return null;
        if (now.refresh !== rec.refresh) continue;
        const t = await whoopRefresh(now.refresh);
        return await save(id, { ...t, refresh_token: t.refresh_token || now.refresh });
      } finally {
        await redis('EVAL', "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0", 1, 'whoop:lock:' + id, me).catch(() => {});
      }
    }
    await sleep(500);
  }
  throw new Error('login is busy');
}
