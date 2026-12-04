// Lyvus OS – přihlášení: heslo (+ volitelně kód z autentizační aplikace) → HttpOnly cookie.
// Ochrana proti hádání hesla: max. 5 chybných pokusů z jedné IP za 15 min, max. 30 za hodinu celkem.
const store = require('../store');
const session = require('../session');

const TOTP_KEY = 'os:totp';
const IP_LIMIT = 5, IP_WINDOW = 15 * 60;
const ALL_LIMIT = 30, ALL_WINDOW = 60 * 60;

// Na Vercelu nastavuje x-vercel-forwarded-for / x-real-ip sám Vercel (návštěvník je nepodvrhne)
const ipOf = (req) => String(req.headers['x-vercel-forwarded-for'] || req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim().slice(0, 64);
async function body(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch { b = {}; } }
  return b || {};
}
async function totpSecret(cfg) {
  if (process.env.OS_TOTP_DISABLE === '1') return '';
  return (await store.redis(cfg, ['GET', TOTP_KEY])) || '';
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  const missing = store.missingConfig(cfg);
  if (missing.length) return res.status(503).json({ error: 'not_configured', missing });

  try {
    if (req.method === 'GET') {
      return res.status(200).json({ ok: session.valid(req, cfg), totp: !!(await totpSecret(cfg)) });
    }
    if (req.method === 'DELETE') { session.clear(res); return res.status(200).json({ ok: true }); }
    if (!session.sameOrigin(req)) return res.status(403).json({ error: 'forbidden' });
    if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST, DELETE'); return res.status(405).json({ error: 'method_not_allowed' }); }

    const b = await body(req);
    const action = b.action || 'login';

    if (action === 'login') {
      const ip = ipOf(req);
      const ipKey = `auth:fail:${ip}`, allKey = 'auth:fail:all';
      const [ipFails, allFails] = await Promise.all([store.redis(cfg, ['GET', ipKey]), store.redis(cfg, ['GET', allKey])]);
      if (Number(ipFails) >= IP_LIMIT || Number(allFails) >= ALL_LIMIT) {
        const ttl = await store.redis(cfg, ['TTL', Number(ipFails) >= IP_LIMIT ? ipKey : allKey]);
        return res.status(429).json({ error: 'locked', retryIn: Math.max(60, Number(ttl) || IP_WINDOW) });
      }
      const fail = async (extra) => {
        if (Number(await store.redis(cfg, ['INCR', ipKey])) === 1) await store.redis(cfg, ['EXPIRE', ipKey, String(IP_WINDOW)]);
        if (Number(await store.redis(cfg, ['INCR', allKey])) === 1) await store.redis(cfg, ['EXPIRE', allKey, String(ALL_WINDOW)]);
        await store.delay(800);
        return res.status(401).json({ error: 'unauthorized', left: Math.max(0, IP_LIMIT - Number(ipFails || 0) - 1), ...extra });
      };
      if (!store.safeEqual(String(b.password || ''), cfg.password)) return fail();
      const secret = await totpSecret(cfg);
      if (secret) {
        if (!b.code) return res.status(401).json({ error: 'totp_required', need: 'totp' });
        if (!session.totpOk(secret, b.code)) return fail({ need: 'totp', error: 'totp_invalid' });
      }
      await store.redis(cfg, ['DEL', ipKey]);
      session.issue(res, cfg);
      return res.status(200).json({ ok: true });
    }

    // nastavení dvoufázového ověření – jen pro přihlášené
    if (!session.valid(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }
    if (action === 'totp-setup') {
      const secret = String(b.secret || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
      if (secret.length < 16) return res.status(400).json({ error: 'invalid_secret' });
      if (!session.totpOk(secret, b.code)) return res.status(400).json({ error: 'totp_invalid', message: 'Kód nesouhlasí – zkontrolujte čas v telefonu a zkuste nový kód.' });
      await store.redis(cfg, ['SET', TOTP_KEY, secret]);
      return res.status(200).json({ ok: true });
    }
    if (action === 'totp-disable') {
      const secret = await totpSecret(cfg);
      if (secret && !session.totpOk(secret, b.code)) return res.status(400).json({ error: 'totp_invalid', message: 'Kód nesouhlasí.' });
      await store.redis(cfg, ['DEL', TOTP_KEY]);
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'unknown_action' });
  } catch (e) {
    return res.status(500).json({ error: 'server_error', message: String(e.message || e) });
  }
};
