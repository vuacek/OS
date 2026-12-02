// Přihlášení do Lyvus OS: ověří heslo (OS_PASSWORD, případně CASHFLOW_PASSWORD).
const store = require('../lib/store');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  if (!cfg.password) return res.status(503).json({ error: 'not_configured', missing: ['OS_PASSWORD'] });
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }
  return res.status(200).json({ ok: true });
};
