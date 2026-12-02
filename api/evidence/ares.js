// Dohledání firmy podle IČO (pro ruční vložení e-mailu v aplikaci).
const store = require('../../lib/evidence/store');
const { aresLookup } = require('../../lib/evidence/ares');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  if (store.missingConfig(cfg).length) return res.status(503).json({ error: 'not_configured' });
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }
  const ico = String((req.query && req.query.ico) || '').replace(/\D/g, '');
  return res.status(200).json(await aresLookup(ico));
};
