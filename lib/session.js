// Lyvus OS – přihlášení přes podepsanou HttpOnly cookie (heslo se v prohlížeči neukládá).
const crypto = require('crypto');

const COOKIE = 'lyvus_os';
const MAX_AGE = 12 * 60 * 60;   // 12 hodin; nečinnost hlídá i prohlížeč (15 min)

function secret(cfg) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  // odvozeno z hesla i tokenu databáze: změna hesla zneplatní všechna přihlášení
  return crypto.createHash('sha256').update(`lyvus-os-session|${cfg.password}|${cfg.token || ''}`).digest('hex');
}
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sign = (data, cfg) => b64u(crypto.createHmac('sha256', secret(cfg)).update(data).digest());

function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  });
  return out;
}

function issue(res, cfg) {
  const now = Math.floor(Date.now() / 1000);
  const payload = b64u(JSON.stringify({ v: 1, iat: now, exp: now + MAX_AGE, n: crypto.randomBytes(8).toString('hex') }));
  const token = `${payload}.${sign(payload, cfg)}`;
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Strict`);
}
function clear(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
}
/** Změny (POST/PUT/DELETE) jen z vlastní stránky – ochrana proti podvrženým požadavkům z cizích webů. */
function sameOrigin(req) {
  const m = String(req.method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return true;
  const origin = req.headers.origin;
  const site = String(req.headers['sec-fetch-site'] || '');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (!origin) return true;
  let h;
  try { h = new URL(origin).host.toLowerCase(); } catch { return false; }
  const ok = ['www.lyvus.eu', 'lyvus.eu', String(req.headers['x-forwarded-host'] || ''), String(req.headers.host || '')].map((x) => x.toLowerCase());
  return !!h && ok.includes(h);
}
function valid(req, cfg) {
  if (!cfg.password) return false;
  if (!sameOrigin(req)) return false;
  const t = cookies(req)[COOKIE];
  if (!t || t.indexOf('.') < 0) return false;
  const [payload, sig] = t.split('.');
  const expect = sign(payload, cfg);
  const a = Buffer.from(sig || ''), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const j = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return j.v === 1 && j.exp > Math.floor(Date.now() / 1000);
  } catch { return false; }
}

/* ---------- TOTP (Google Authenticator, Hesla v iPhonu, Microsoft Authenticator) ---------- */
function base32Decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '', out = [];
  String(s || '').toUpperCase().replace(/[^A-Z2-7]/g, '').split('').forEach((c) => { bits += A.indexOf(c).toString(2).padStart(5, '0'); });
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function totpAt(secretB32, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secretB32)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1000000;
  return String(code).padStart(6, '0');
}
function totpOk(secretB32, code) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6 || !secretB32) return false;
  const now = Math.floor(Date.now() / 30000);
  return [-1, 0, 1].some((d) => crypto.timingSafeEqual(Buffer.from(totpAt(secretB32, now + d)), Buffer.from(c)));
}

module.exports = { issue, clear, valid, sameOrigin, totpOk, totpAt };
