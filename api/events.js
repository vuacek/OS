// Lyvus OS: nadcházející události (pravidelné měsíční platby, splátky, jednorázové termíny) v Upstash Redis.
const store = require('../lib/store');

const KEY = 'os:udalosti';
const BACKUP_PREFIX = 'os:udalosti:zaloha:';
const BACKUP_TTL = 60 * 60 * 24 * 90;

async function read(cfg) {
  const raw = await store.redis(cfg, ['GET', KEY]);
  if (!raw) return { events: null, updatedAt: null };
  const j = JSON.parse(raw);
  return { events: Array.isArray(j.events) ? j.events : [], updatedAt: j.updatedAt || null };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  const missing = store.missingConfig(cfg);
  if (missing.length) return res.status(503).json({ error: 'not_configured', missing });
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }

  try {
    if (req.method === 'GET') return res.status(200).json(await read(cfg));
    if (req.method === 'PUT') {
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body || '{}');
      if (!body || !Array.isArray(body.events)) return res.status(400).json({ error: 'invalid_body' });
      const current = await read(cfg);
      if (current.updatedAt && body.baseUpdatedAt !== current.updatedAt) {
        return res.status(409).json({ error: 'conflict', updatedAt: current.updatedAt });
      }
      const updatedAt = new Date().toISOString();
      const payload = JSON.stringify({ events: body.events, updatedAt });
      await store.redis(cfg, ['SET', KEY, payload]);
      await store.redis(cfg, ['SET', BACKUP_PREFIX + updatedAt.slice(0, 10), payload, 'EX', String(BACKUP_TTL)]);
      return res.status(200).json({ ok: true, updatedAt });
    }
    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    return res.status(500).json({ error: 'server_error', message: String(e.message || e) });
  }
};
