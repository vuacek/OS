// Nastavení aplikace (údaje dodavatele, ceník, šablony smlouvy a e-mailu) – sdílené pro všechny uživatele.
const store = require('../../lib/evidence/store');

const KEY = 'evidence-smluv:nastaveni';

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  if (store.missingConfig(cfg).length) return res.status(503).json({ error: 'not_configured' });
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }

  try {
    if (req.method === 'GET') return res.status(200).json({ settings: await store.getJSON(cfg, KEY) });
    if (req.method === 'PUT') {
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body || '{}');
      if (!body || typeof body.settings !== 'object' || Array.isArray(body.settings)) return res.status(400).json({ error: 'invalid_body' });
      await store.setJSON(cfg, KEY, body.settings);
      return res.status(200).json({ ok: true });
    }
    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    return res.status(500).json({ error: 'server_error', message: String(e.message || e) });
  }
};
