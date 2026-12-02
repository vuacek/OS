// Lyvus OS – vyhledání odběratele v ARES podle IČO (název, DIČ, adresa po řádcích).
const store = require('../lib/store');
const BASE = 'https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/';

function address(s) {
  if (!s) return { street: '', city: '', zip: '', country: 'Česká republika' };
  const num = [s.cisloDomovni, s.cisloOrientacni ? `${s.cisloOrientacni}${s.cisloOrientacniPismeno || ''}` : ''].filter(Boolean).join('/');
  const street = `${s.nazevUlice || s.nazevCastiObce || s.nazevObce || ''} ${num}`.trim();
  let city = s.nazevObce || '';
  if (s.nazevMestskeCastiObvodu && /^Praha \d+$/.test(s.nazevMestskeCastiObvodu)) city = s.nazevMestskeCastiObvodu;
  const zip = s.psc ? String(s.psc).replace(/^(\d{3})(\d{2})$/, '$1 $2') : '';
  return { street, city, zip, country: s.kodStatu && s.kodStatu !== 'CZ' ? (s.nazevStatu || s.kodStatu) : 'Česká republika', text: s.textovaAdresa || '' };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  if (!cfg.password) return res.status(503).json({ error: 'not_configured' });
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }
  const ico = String((req.query && req.query.ico) || '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(ico)) return res.status(400).json({ error: 'invalid_ico', message: 'IČO musí mít 8 číslic.' });
  try {
    const r = await fetch(BASE + ico, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(7000) });
    if (r.status === 404 || r.status === 400) return res.status(404).json({ error: 'not_found', message: 'Firma s tímto IČO v ARES není.' });
    if (!r.ok) return res.status(502).json({ error: 'ares_error', message: `ARES odpověděl ${r.status}` });
    const j = await r.json();
    return res.status(200).json({ ico, name: j.obchodniJmeno || '', dic: j.dic || '', ...address(j.sidlo) });
  } catch (e) {
    return res.status(502).json({ error: 'ares_error', message: String(e.message || e) });
  }
};
