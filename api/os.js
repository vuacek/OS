// Lyvus OS – jedna serverová funkce pro všechny aplikace OS (bezplatný Vercel povoluje max. 12 funkcí).
// Adresy /os/api/<název> se sem přesměrují ve vercel.json jako /api/os?fn=<název>.
// Moduly se načítají až při použití (rychlejší start).
const handlers = {
  auth: () => require('../lib/handlers/auth'),
  cashflow: () => require('../lib/handlers/cashflow'),
  hotel: () => require('../lib/handlers/hotel'),
  events: () => require('../lib/handlers/events'),
  vydaje: () => require('../lib/handlers/vydaje'),
  fakturace: () => require('../lib/handlers/fakturace'),
  ares: () => require('../lib/handlers/ares'),
  mail: () => require('../lib/handlers/mail'),
  doklady: () => require('../lib/handlers/doklady'),
};

module.exports = async function handler(req, res) {
  const name = String((req.query && req.query.fn) || '').replace(/[^a-z]/g, '');
  const load = handlers[name];
  res.setHeader('Cache-Control', 'no-store');
  if (!load) return res.status(404).json({ error: 'not_found' });
  return load()(req, res);
};
