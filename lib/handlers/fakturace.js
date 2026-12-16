// Lyvus OS – Fakturace: dodavatelé, odběratelé a vydané faktury v Upstash Redis.
const store = require('../store');
const crypto = require('crypto');

const PDF_KEY = (id, i) => `fakturace:pdf:${id}:${i}`;
const CHUNK = 400 * 1024;
const MAX_UPLOAD = 3 * 1024 * 1024;

async function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const t = Buffer.concat(chunks).toString('utf8');
  return t ? JSON.parse(t) : {};
}

/** Import PDF faktur: přečíst, rozpoznat vystavitele a údaje, uložit PDF (po částech). */
async function importPdf(cfg, b) {
  const buf = Buffer.from(String(b.data || ''), 'base64');
  if (!buf.length) return { status: 400, body: { error: 'empty', message: 'Prázdný soubor.' } };
  if (buf.length > MAX_UPLOAD) return { status: 413, body: { error: 'too_big', message: 'Soubor je větší než 3 MB.' } };
  if (!buf.subarray(0, 1024).toString('latin1').includes('%PDF')) return { status: 415, body: { error: 'not_pdf', message: 'Nejde o PDF.' } };
  const { readPdf } = require('../pdfread');
  const { parseInvoice } = require('../invoiceparse');
  let text = '', encrypted = false;
  try { const r = readPdf(buf, { firstPage: false }); text = r.smart || r.text || ''; encrypted = r.encrypted; } catch { /* nečitelné */ }
  const suppliers = Array.isArray(b.suppliers) ? b.suppliers.slice(0, 20).map((x) => ({ id: String(x.id || ''), name: String(x.name || ''), ico: String(x.ico || ''), dic: String(x.dic || '') })) : [];
  const parsed = parseInvoice(text, suppliers);
  const id = crypto.randomBytes(9).toString('hex');
  const b64 = buf.toString('base64');
  const n = Math.ceil(b64.length / CHUNK) || 1;
  for (let i = 0; i < n; i++) await store.redis(cfg, ['SET', PDF_KEY(id, i), b64.slice(i * CHUNK, (i + 1) * CHUNK)]);
  return { status: 200, body: { ok: true, pdf: { id, chunks: n, name: String(b.name || 'faktura.pdf').slice(0, 160), size: buf.length }, parsed, readable: text.replace(/\s/g, '').length > 30, encrypted } };
}
async function getPdf(cfg, id, chunks) {
  let b64 = '';
  for (let i = 0; i < chunks; i++) b64 += (await store.redis(cfg, ['GET', PDF_KEY(id, i)])) || '';
  return Buffer.from(b64, 'base64');
}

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
    const action = String((req.query && req.query.action) || '');
    if (action === 'import' && req.method === 'POST') { const r = await importPdf(cfg, await readBody(req)); return res.status(r.status).json(r.body); }
    if (action === 'pdf' && req.method === 'GET') {
      const id = String(req.query.id || '').replace(/[^a-f0-9]/g, ''), chunks = Math.min(40, Number(req.query.n) || 1);
      if (!id) return res.status(400).json({ error: 'bad_id' });
      const buf = await getPdf(cfg, id, chunks);
      if (!buf.length) return res.status(404).json({ error: 'not_found' });
      const name = String(req.query.name || 'faktura.pdf').replace(/[^\w.\- ]+/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(String(req.query.name || 'faktura.pdf'))}`);
      res.setHeader('Content-Length', String(buf.length));
      res.statusCode = 200;
      return res.end(buf);
    }
    if (action === 'reparse' && req.method === 'POST') {
      // znovu přečíst uložená PDF (opravené čtení částek)
      const b = await readBody(req);
      const { readPdf } = require('../pdfread');
      const { parseInvoice } = require('../invoiceparse');
      const suppliers = Array.isArray(b.suppliers) ? b.suppliers.slice(0, 20) : [];
      const out = {};
      for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, 200)) {
        const id = String(it.id || '').replace(/[^a-f0-9]/g, '');
        if (!id) continue;
        try {
          const buf = await getPdf(cfg, id, Math.min(40, Number(it.chunks) || 1));
          const r = readPdf(buf, { firstPage: false });
          out[id] = parseInvoice(r.smart || r.text || '', suppliers);
        } catch { out[id] = null; }
      }
      return res.status(200).json({ ok: true, parsed: out });
    }
    if (action === 'pdfdel' && req.method === 'POST') {
      const b = await readBody(req);
      const id = String(b.id || '').replace(/[^a-f0-9]/g, ''), chunks = Math.min(40, Number(b.chunks) || 1);
      if (id) for (let i = 0; i < chunks; i++) await store.redis(cfg, ['DEL', PDF_KEY(id, i)]);
      return res.status(200).json({ ok: true });
    }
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
