// Hotel provoz: měsíční příjmy hotelů a výdaje – čtení a ukládání do Upstash Redis.
const store = require('../lib/store');

const KEY = 'hotel:data';
const BACKUP_PREFIX = 'hotel:zaloha:';
const BACKUP_TTL = 60 * 60 * 24 * 90; // denní zálohy 90 dní

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

async function read(cfg) {
  const raw = await store.redis(cfg, ['GET', KEY]);
  if (!raw) return { months: {}, hotels: null, items: null, hotelOff: null, updatedAt: null };
  const j = JSON.parse(raw);
  return {
    months: isObj(j.months) ? j.months : {},
    hotels: Array.isArray(j.hotels) ? j.hotels : null,
    items: Array.isArray(j.items) ? j.items : null,
    hotelOff: Array.isArray(j.hotelOff) ? j.hotelOff : null,
    updatedAt: j.updatedAt || null,
  };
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
      if (!body || !isObj(body.months) || !Array.isArray(body.hotels) || !Array.isArray(body.items)) {
        return res.status(400).json({ error: 'invalid_body' });
      }
      const current = await read(cfg);
      if (current.updatedAt && body.baseUpdatedAt !== current.updatedAt) {
        return res.status(409).json({ error: 'conflict', updatedAt: current.updatedAt });
      }
      const updatedAt = new Date().toISOString();
      const hotelOff = Array.isArray(body.hotelOff) ? body.hotelOff.map(String) : [];
      const payload = JSON.stringify({ months: body.months, hotels: body.hotels, hotelOff, items: body.items, updatedAt });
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
