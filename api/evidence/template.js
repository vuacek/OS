// Vlastní Word šablona smlouvy (nahraná v Nastavení). Bez ní se použije templates/smlouva-sidlo.docx.
const store = require('../../lib/evidence/store');

const KEY = 'evidence-smluv:sablona-smlouvy';
const MAX_BASE64 = 950 * 1024; // Upstash free: max. 1 MB na požadavek

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  if (store.missingConfig(cfg).length) return res.status(503).json({ error: 'not_configured' });
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }

  try {
    if (req.method === 'GET') return res.status(200).json({ template: await store.getJSON(cfg, KEY) });
    if (req.method === 'PUT') {
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body || '{}');
      const t = body && body.template;
      if (t === null) { await store.redis(cfg, ['DEL', KEY]); return res.status(200).json({ ok: true }); }
      if (!t || typeof t.data !== 'string' || !t.name) return res.status(400).json({ error: 'invalid_body' });
      if (t.data.length > MAX_BASE64) return res.status(413).json({ error: 'too_large' });
      await store.setJSON(cfg, KEY, { name: String(t.name).slice(0, 200), uploaded: t.uploaded || new Date().toISOString(), data: t.data });
      return res.status(200).json({ ok: true });
    }
    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    return res.status(500).json({ error: 'server_error', message: String(e.message || e) });
  }
};
