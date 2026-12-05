// Lyvus OS – Doklady: sám projde Gmail (IMAP) a najde faktury / daňové doklady podle klíčových slov.
// Ukládá jen přehled (kdo, kdy, předmět, přílohy) do Upstash; soubory se stahují na požádání přímo z Gmailu.
// Nastavení ve Vercelu: DOKLADY_IMAP_USER (Gmail adresa), DOKLADY_IMAP_PASSWORD (heslo aplikace Google),
// volitelně DOKLADY_IMAP_HOST (výchozí imap.gmail.com). Když chybí, použije se Gmail z Fakturace (FAKTURY_SMTP_*).
// Automatika: Vercel Cron volá /api/doklady (hlavička Authorization: Bearer CRON_SECRET) – každý den
// projde aktuální měsíc a během prvních 5 dnů v měsíci i ten předchozí.
const { ImapFlow } = require('imapflow');
const store = require('../store');

const SETTINGS_KEY = 'doklady:settings';
const MONTH_PREFIX = 'doklady:m:';
const META_KEY = 'doklady:meta';
const MAX_MESSAGES = 400;
const MAX_FILE = 4 * 1024 * 1024;          // Vercel: odpověď max. 4,5 MB
const DEFAULTS = {
  keywords: ['faktura', 'faktury', 'fakturu', 'daňový doklad', 'daňové doklady', 'invoice', 'invoices'],
  exts: ['pdf', 'isdoc', 'isdocx', 'xml'],
  skipSent: true,
};
const TYPES = { pdf: 'application/pdf', xml: 'application/xml', isdoc: 'application/xml', isdocx: 'application/zip', zip: 'application/zip' };

/* ---------- nastavení schránky ---------- */
function account() {
  let user = (process.env.DOKLADY_IMAP_USER || '').trim();
  let pass = (process.env.DOKLADY_IMAP_PASSWORD || '').replace(/\s+/g, '');
  let host = (process.env.DOKLADY_IMAP_HOST || 'imap.gmail.com').trim();
  let source = 'doklady';
  if (!user || !pass) {
    const fh = (process.env.FAKTURY_SMTP_HOST || '').trim();
    if (/gmail\.com$/i.test(fh) && process.env.FAKTURY_SMTP_USER && process.env.FAKTURY_SMTP_PASSWORD) {
      user = process.env.FAKTURY_SMTP_USER.trim();
      pass = process.env.FAKTURY_SMTP_PASSWORD.replace(/\s+/g, '');
      host = 'imap.gmail.com';
      source = 'fakturace';
    }
  }
  if (user && !user.includes('@') && /gmail\.com$/i.test(host)) user += '@gmail.com';
  return { host, port: 993, user, pass, source, configured: !!(host && user && pass) };
}

function connect(acc) {
  return new ImapFlow({ host: acc.host, port: acc.port, secure: true, auth: { user: acc.user, pass: acc.pass }, logger: false });
}

/** Složka „Všechny zprávy“ (Gmail ji pojmenuje podle jazyka, proto hledáme podle příznaku \All). */
async function allMailbox(client) {
  const list = await client.list();
  const all = list.find((m) => m.specialUse === '\\All');
  if (all) return all.path;
  const named = list.find((m) => /^\[gmail\]\/(all mail|všechny zprávy)$/i.test(m.path));
  return named ? named.path : 'INBOX';
}

/* ---------- data ---------- */
async function getJSON(cfg, key) {
  const raw = await store.redis(cfg, ['GET', key]);
  return raw ? JSON.parse(raw) : null;
}
const setJSON = (cfg, key, v) => store.redis(cfg, ['SET', key, JSON.stringify(v)]);

async function settings(cfg) {
  const s = (await getJSON(cfg, SETTINGS_KEY)) || {};
  return {
    keywords: Array.isArray(s.keywords) && s.keywords.length ? s.keywords : DEFAULTS.keywords,
    exts: Array.isArray(s.exts) && s.exts.length ? s.exts : DEFAULTS.exts,
    skipSent: s.skipSent !== undefined ? !!s.skipSent : DEFAULTS.skipSent,
    updatedAt: s.updatedAt || null,
  };
}

/* ---------- čas: hranice měsíce v pražském čase ---------- */
function tzOffsetMs(ts) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Prague', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(ts)).reduce((o, p) => { o[p.type] = p.value; return o; }, {});
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(ts / 1000) * 1000;
}
function pragueMonthStart(y, m) {
  const guess = Date.UTC(y, m - 1, 1);
  return guess - tzOffsetMs(guess);
}
function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const start = pragueMonthStart(y, m);
  const end = m === 12 ? pragueMonthStart(y + 1, 1) : pragueMonthStart(y, m + 1);
  return { start, end };
}
function pragueMonth(ts) {
  const d = new Date(ts + tzOffsetMs(ts));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
const validMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));

/* ---------- dotaz pro Gmail ---------- */
const stripDia = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function gmailQuery(s, month, asciiOnly) {
  const { start, end } = monthRange(month);
  const terms = new Set();
  for (const k of s.keywords) {
    const w = String(k).trim().replace(/"/g, '');
    if (!w) continue;
    if (!asciiOnly) terms.add(w);
    terms.add(stripDia(w));
  }
  const q = [...terms].map((t) => (/\s/.test(t) ? `"${t}"` : t)).join(' OR ');
  return `after:${Math.floor(start / 1000)} before:${Math.floor(end / 1000)} (${q})${s.skipSent ? ' -in:sent' : ''}`;
}

/* ---------- přílohy ze struktury e-mailu ---------- */
// dekódování názvů typu =?UTF-8?Q?Faktura_=C4=8D.1.pdf?= (libmime, pokud je k dispozici, jinak vlastní)
function ownDecodeWords(str) {
  return String(str).replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (all, cs, enc, txt) => {
    try {
      const bytes = enc.toUpperCase() === 'B'
        ? Buffer.from(txt, 'base64')
        : Buffer.from(txt.replace(/_/g, ' ').replace(/=([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
      return new TextDecoder(cs.toLowerCase().split('*')[0]).decode(bytes);
    } catch (_) { return all; }
  });
}
let decodeWords = ownDecodeWords;
try { decodeWords = require('libmime').decodeWords; } catch (_) { /* volitelné */ }
function fileName(node) {
  const n = (node.dispositionParameters && node.dispositionParameters.filename) || (node.parameters && node.parameters.name) || '';
  try { return decodeWords(String(n)); } catch (_) { return String(n); }
}
function attachments(structure, exts) {
  const out = [];
  const walk = (node) => {
    if (!node) return;
    if (Array.isArray(node.childNodes) && node.childNodes.length) { node.childNodes.forEach(walk); return; }
    const name = fileName(node);
    const type = String(node.type || '').toLowerCase();
    const ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1];
    const okExt = ext && exts.includes(ext.toLowerCase());
    if (okExt || type === 'application/pdf') {
      out.push({ part: node.part || '1', name: name || 'doklad.pdf', size: node.size || 0, type });
    }
  };
  walk(structure);
  return out;
}

/* ---------- prohledání jednoho měsíce ---------- */
async function scanMonth(cfg, acc, month) {
  const s = await settings(cfg);
  const client = connect(acc);
  const items = [];
  let query = gmailQuery(s, month, false);
  let truncated = false;
  await client.connect();
  try {
    const box = await allMailbox(client);
    const lock = await client.getMailboxLock(box, { readOnly: true });
    try {
      let uids;
      try { uids = await client.search({ gmraw: query }, { uid: true }); } catch (e) {
        // některé servery odmítnou diakritiku v dotazu – zkusit bez ní
        query = gmailQuery(s, month, true);
        uids = await client.search({ gmraw: query }, { uid: true });
      }
      uids = (uids || []).sort((a, b) => a - b);
      if (uids.length > MAX_MESSAGES) { truncated = true; uids = uids.slice(-MAX_MESSAGES); }
      if (uids.length) {
        for await (const msg of client.fetch(uids, { uid: true, envelope: true, bodyStructure: true, internalDate: true, emailId: true, threadId: true }, { uid: true })) {
          const env = msg.envelope || {};
          const from = (env.from && env.from[0]) || {};
          const date = env.date ? new Date(env.date) : (msg.internalDate ? new Date(msg.internalDate) : null);
          items.push({
            id: String(msg.emailId || `uid-${msg.uid}`),
            thread: msg.threadId ? String(msg.threadId) : '',
            uid: msg.uid,
            date: date && !isNaN(date) ? date.toISOString() : null,
            from: { name: from.name || '', address: from.address || '' },
            subject: env.subject || '',
            atts: attachments(msg.bodyStructure, s.exts.map((x) => String(x).toLowerCase())),
          });
        }
      }
      const uidValidity = client.mailbox && client.mailbox.uidValidity ? String(client.mailbox.uidValidity) : '';
      items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
      // zachovat ruční značky (hotovo / skryto) z předchozího hledání
      const prev = (await getJSON(cfg, MONTH_PREFIX + month)) || { items: [] };
      const flags = new Map((prev.items || []).map((i) => [i.id, i]));
      for (const it of items) {
        const p = flags.get(it.id);
        if (p) { if (p.done) it.done = p.done; if (p.hidden) it.hidden = true; }
      }
      const rec = { month, account: acc.user, mailbox: box, uidValidity, query, truncated, scannedAt: new Date().toISOString(), items };
      await setJSON(cfg, MONTH_PREFIX + month, rec);
      const meta = (await getJSON(cfg, META_KEY)) || { months: {} };
      meta.months = meta.months || {};
      meta.months[month] = { scannedAt: rec.scannedAt, docs: items.filter((i) => !i.hidden).reduce((n, i) => n + i.atts.length, 0), emails: items.length };
      await setJSON(cfg, META_KEY, meta);
      return rec;
    } finally { lock.release(); }
  } finally {
    await client.logout().catch(() => { try { client.close(); } catch (_) { /* ignore */ } });
  }
}

/* ---------- stažení jedné přílohy ---------- */
async function downloadFile(acc, rec, item, part) {
  const client = connect(acc);
  await client.connect();
  try {
    const lock = await client.getMailboxLock(rec.mailbox || (await allMailbox(client)), { readOnly: true });
    try {
      let uid = item.uid;
      const sameBox = rec.uidValidity && client.mailbox && String(client.mailbox.uidValidity) === rec.uidValidity;
      if (!sameBox && item.id && !item.id.startsWith('uid-')) {
        const found = await client.search({ emailId: item.id }, { uid: true });
        uid = found && found[0];
      }
      if (!uid) throw Object.assign(new Error('E-mail už v Gmailu není.'), { code: 'gone' });
      const { content } = await client.download(String(uid), part, { uid: true, maxBytes: MAX_FILE + 1 });
      const chunks = [];
      let size = 0;
      for await (const c of content) { size += c.length; if (size > MAX_FILE) throw Object.assign(new Error('Příloha je větší než 4 MB – otevřete ji v Gmailu.'), { code: 'too_large' }); chunks.push(c); }
      return Buffer.concat(chunks);
    } finally { lock.release(); }
  } finally {
    await client.logout().catch(() => { try { client.close(); } catch (_) { /* ignore */ } });
  }
}

function cronOk(req) {
  const secret = process.env.CRON_SECRET || '';
  const auth = String(req.headers.authorization || '');
  return !!secret && auth.startsWith('Bearer ') && store.safeEqual(auth.slice(7), secret);
}

function body(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch { b = {}; } }
  return b || {};
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  const missing = store.missingConfig(cfg);
  if (missing.length) return res.status(503).json({ error: 'not_configured', missing });
  const acc = account();
  const q = req.query || {};

  // automatické spuštění z Vercel Cron
  if (cronOk(req)) {
    if (!acc.configured) return res.status(503).json({ error: 'imap_not_configured' });
    const now = Date.now();
    const months = [pragueMonth(now)];
    const day = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', day: 'numeric' }).format(new Date(now)));
    if (day <= 5) months.unshift(pragueMonth(monthRange(months[0]).start - 86400000));
    const done = [];
    try {
      for (const m of months) { const r = await scanMonth(cfg, acc, m); done.push({ month: m, emails: r.items.length }); }
      return res.status(200).json({ ok: true, done });
    } catch (e) { return res.status(502).json({ error: 'imap_error', message: String((e && (e.responseText || e.message)) || e), done }); }
  }

  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }

  try {
    if (req.method === 'GET') {
      const action = String(q.action || '');
      if (action === 'file') {
        const month = String(q.month || '');
        if (!validMonth(month)) return res.status(400).json({ error: 'invalid_month' });
        if (!acc.configured) return res.status(503).json({ error: 'imap_not_configured' });
        const rec = await getJSON(cfg, MONTH_PREFIX + month);
        const item = rec && rec.items.find((i) => i.id === String(q.id || ''));
        const att = item && item.atts.find((a) => a.part === String(q.part || ''));
        if (!att) return res.status(404).json({ error: 'not_found' });
        let buf;
        try { buf = await downloadFile(acc, rec, item, att.part); } catch (e) {
          const code = e.code === 'too_large' ? 413 : e.code === 'gone' ? 410 : 502;
          return res.status(code).json({ error: e.code || 'imap_error', message: String(e.message || e) });
        }
        const ext = ((att.name.match(/\.([a-z0-9]+)$/i) || [])[1] || '').toLowerCase();
        const type = TYPES[ext] || (att.type === 'application/pdf' ? 'application/pdf' : 'application/octet-stream');
        const ascii = att.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_');
        const disp = q.inline === '1' && type === 'application/pdf' ? 'inline' : 'attachment';
        res.setHeader('Content-Type', type);
        res.setHeader('Content-Disposition', `${disp}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(att.name)}`);
        res.setHeader('Content-Length', String(buf.length));
        return res.status(200).end(buf);
      }
      // přehled: stav schránky, nastavení, souhrn měsíců + data zvoleného měsíce
      const month = validMonth(q.month) ? q.month : pragueMonth(Date.now());
      const [s, meta, rec] = await Promise.all([settings(cfg), getJSON(cfg, META_KEY), getJSON(cfg, MONTH_PREFIX + month)]);
      return res.status(200).json({
        account: { configured: acc.configured, user: acc.user, source: acc.source },
        cron: !!process.env.CRON_SECRET,
        settings: s,
        months: (meta && meta.months) || {},
        month,
        data: rec,
      });
    }

    if (req.method === 'POST') {
      const b = body(req);
      if (b.action === 'scan') {
        if (!validMonth(b.month)) return res.status(400).json({ error: 'invalid_month' });
        if (!acc.configured) return res.status(503).json({ error: 'imap_not_configured' });
        try {
          return res.status(200).json({ ok: true, data: await scanMonth(cfg, acc, b.month) });
        } catch (e) {
          const msg = String((e && (e.responseText || e.message)) || e);
          const auth = /auth|credential|invalid|password|login/i.test(msg);
          return res.status(502).json({ error: auth ? 'imap_auth' : 'imap_error', message: msg });
        }
      }
      if (b.action === 'flag') {
        if (!validMonth(b.month)) return res.status(400).json({ error: 'invalid_month' });
        const key = MONTH_PREFIX + b.month;
        const rec = await getJSON(cfg, key);
        const item = rec && rec.items.find((i) => i.id === String(b.id || ''));
        if (!item) return res.status(404).json({ error: 'not_found' });
        if ('done' in b) { if (b.done) item.done = new Date().toISOString(); else delete item.done; }
        if ('hidden' in b) { if (b.hidden) item.hidden = true; else delete item.hidden; }
        await setJSON(cfg, key, rec);
        const meta = (await getJSON(cfg, META_KEY)) || { months: {} };
        meta.months = meta.months || {};
        if (meta.months[b.month]) meta.months[b.month].docs = rec.items.filter((i) => !i.hidden).reduce((n, i) => n + i.atts.length, 0);
        await setJSON(cfg, META_KEY, meta);
        return res.status(200).json({ ok: true, item });
      }
      return res.status(400).json({ error: 'invalid_action' });
    }

    if (req.method === 'PUT') {
      const b = body(req);
      const clean = (arr, max) => (Array.isArray(arr) ? arr : []).map((x) => String(x).trim()).filter(Boolean).slice(0, max);
      const keywords = clean(b.keywords, 40).map((x) => x.slice(0, 60));
      const exts = clean(b.exts, 10).map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
      if (!keywords.length) return res.status(400).json({ error: 'no_keywords', message: 'Zadejte aspoň jedno klíčové slovo.' });
      const s = { keywords, exts: exts.length ? exts : DEFAULTS.exts, skipSent: !!b.skipSent, updatedAt: new Date().toISOString() };
      await setJSON(cfg, SETTINGS_KEY, s);
      return res.status(200).json({ ok: true, settings: s });
    }

    res.setHeader('Allow', 'GET, POST, PUT');
    return res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    return res.status(500).json({ error: 'server_error', message: String(e.message || e) });
  }
};

// pro testy
module.exports._test = { gmailQuery, monthRange, pragueMonth, attachments, account };
