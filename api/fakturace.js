// Lyvus OS – Fakturace: dodavatelé, odběratelé a vydané faktury v Upstash Redis.
const store = require('../lib/store');

const KEY = 'fakturace:data';
const BACKUP_PREFIX = 'fakturace:zaloha:';
const BACKUP_TTL = 60 * 60 * 24 * 180;   // denní zálohy půl roku
const LISTS = ['suppliers', 'customers', 'invoices'];

async function read(cfg) {
  const raw = await store.redis(cfg, ['GET', KEY]);
  const out = { suppliers: null, customers: null, invoices: null, updatedAt: null };
  if (!raw) return out;
  const j = JSON.parse(raw);
  LISTS.forEach((k) => { out[k] = Array.isArray(j[k]) ? j[k] : []; });
  out.updatedAt = j.updatedAt || null;
  return out;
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
      if (!body || !LISTS.every((k) => Array.isArray(body[k]))) return res.status(400).json({ error: 'invalid_body' });
      const current = await read(cfg);
      if (current.updatedAt && body.baseUpdatedAt !== current.updatedAt) return res.status(409).json({ error: 'conflict', updatedAt: current.updatedAt });
      const updatedAt = new Date().toISOString();
      const doc = { updatedAt };
      LISTS.forEach((k) => { doc[k] = body[k]; });
      const payload = JSON.stringify(doc);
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
