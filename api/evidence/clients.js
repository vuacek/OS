// Čtení a ukládání evidence klientů.
const store = require('../../lib/evidence/store');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();

  const missing = store.missingConfig(cfg);
  if (missing.length) return res.status(503).json({ error: 'not_configured', missing });

  if (!store.passwordOk(req, cfg)) {
    await store.delay(600); // zpomalení zkoušení hesel
    return res.status(401).json({ error: 'unauthorized' });
  }

  try {
    if (req.method === 'GET') {
      return res.status(200).json(await store.readData(cfg));
    }

    if (req.method === 'PUT') {
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body || '{}');
      if (!body || !Array.isArray(body.clients)) return res.status(400).json({ error: 'invalid_body' });

      const current = await store.readData(cfg);
      if (current.updatedAt && body.baseUpdatedAt !== current.updatedAt) {
        return res.status(409).json({ error: 'conflict', updatedAt: current.updatedAt });
      }
      const updatedAt = await store.writeData(cfg, body.clients);
      return res.status(200).json({ ok: true, updatedAt });
    }

    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    return res.status(500).json({ error: 'server_error', message: String(e.message || e) });
  }
};
