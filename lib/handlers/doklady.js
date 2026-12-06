// Lyvus OS – Doklady: stahování faktur, daňových dokladů a účtenek z e-mailové schránky (IMAP).
// Zásady spolehlivosti:
//  • prochází KAŽDÝ e-mail daného měsíce (nespoléhá na hledání serveru, které chybuje na diakritice),
//  • kandidát = klíčové slovo (předmět, text, příloha, odesílatel) NEBO jakákoli příloha PDF/DOC/DOCX/ISDOC,
//  • nic se nezahodí potichu: co se nepodaří stáhnout, je „k vyřízení“, měsíc je kompletní až po vyřízení všeho,
//  • schránku jen čte (nemaže, nepřesouvá, neoznačuje jako přečtené).
// Soubory z příloh se neukládají – stahují se ze schránky při stažení (schránka = archiv).
// Ukládají se jen soubory nalezené za odkazem a ručně nahrané (po částech v Redis).
const crypto = require('crypto');
const store = require('../store');
const { docText } = require('../doctext');
const CV = 6;   // verze rozpoznávání – starší položky „ke kontrole“ se při dalším prohledání posoudí znovu

const P = 'doklady:';
const K = {
  settings: P + 'settings',
  status: P + 'status',
  lock: P + 'lock',
  month: (m) => `${P}m:${m}`,
  file: (id, i) => `${P}f:${id}:${i}`,
};
const CHUNK = 400 * 1024;               // base64 znaků na jeden klíč
const MAX_FILE = 4 * 1024 * 1024;       // 4 MB (limit odpovědi Vercelu je 4,5 MB)
const MAX_UPLOAD = 3 * 1024 * 1024;     // ruční nahrání: 3 MB (base64 se vejde do limitu požadavku 4,5 MB)
const DOC_EXT = /\.(pdf|docx?|isdocx?|xml)$/i;
const DOC_TYPES = /^(application\/(pdf|x-pdf|msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document|vnd\.ms-word|isdoc|x-isdoc))/i;

/* ---------- klíčová slova ---------- */
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// Předmět, název přílohy, odesílatel: stačí kořen slova
const STRONG = [
  /faktur/, /doklad/, /uctenk/, /invoice/, /receipt/, /rechnung/, /quittung/, /vyuctovan/, /dobropis/,
  /pro ?forma/, /\bfactur/, /fattura/, /\bhoa don\b/, /\bbilling\b/, /\bisdoc/, /tax document/, /credit note/, /paragon/,
  /potvrzeni o (platbe|zaplaceni)/, /payment confirmation/, /\bbeleg\b/, /\bvypis z uctu\b/,
];
// Text e-mailu: jen tvary slov (ne „fakturační adresa“ v patičce obchodu)
const BODY = [
  /\bfaktur(a|y|u|ou|e|ami|ach|am|y|ovi)?\b/, /\bfakturu?\b/, /\bdanov\w* doklad\w*/, /\bdoklad(u|y|em|ech|um|e)?\b/,
  /\buctenk(a|y|u|ou|e|ami|ach|am)?\b/, /\buctenek\b/, /\buctence\b/, /\binvoices?\b/, /\breceipts?\b/, /\brechnung(en)?\b/,
  /\bvyuctovani\b/, /\bdobropis\w*/, /\bproforma\b/, /\bpro forma\b/, /\bfacturas?\b/, /\bfactures?\b/, /\bhoa don\b/, /\bisdoc\b/,
  /\bpotvrzeni o (platbe|zaplaceni)\b/, /\bpayment (confirmation|receipt)\b/, /\bfakturami\b/, /\bfakturach\b/, /\bfakturam\b/,
];
const KEYWORDS_SHOWN = 'Doklad = na 1. straně PDF/DOC/DOCX je klíčové slovo A ZÁROVEŇ Lyvus Marketing s.r.o. (CZ01977750) nebo Lyvus Properties s.r.o. (CZ19172699). Klíčová slova: vyúčtování, faktura, faktury, faktur, faktuře, fakturou, fakturu, fakturám, fakturách, fakturami, zálohová faktura, proforma, daňový doklad (všechny tvary), doklad, účtenka (všechny tvary), vyúčtování, dobropis, potvrzení o platbě, invoice, invoices, receipt, credit note, billing, Rechnung, Quittung, Beleg, factura, facture, fattura, hóa đơn, ISDOC';
const LINK_WORDS = /faktur|doklad|invoice|uctenk|receipt|rechnung|vyuctovan|download|stahn|stazen|\bpdf\b|\.pdf|isdoc|billing|dobropis/;
const LINK_BAD = /unsubscribe|odhlas|odhlaseni|preferenc|newsletter|facebook\.com|instagram\.com|twitter\.com|x\.com\/|linkedin\.com|youtube\.com|tiktok|apps\.apple\.com|play\.google|mailto:|tel:|\/privacy|gdpr|obchodni-podminky|terms/;

function kwMatch(text, list, extra) {
  const t = norm(text);
  if (!t) return '';
  for (const re of list) { const m = t.match(re); if (m) return m[0]; }
  for (const w of extra || []) { const n = norm(w).trim(); if (n && t.includes(n)) return n; }
  return '';
}

/* ---------- konfigurace schránky ---------- */
function mailConfig() {
  const user = (process.env.DOKLADY_IMAP_USER || '').trim();
  let host = (process.env.DOKLADY_IMAP_HOST || '').trim();
  const dom = user.split('@')[1] || '';
  if (!host) {
    if (/gmail\.com|googlemail\.com/i.test(dom)) host = 'imap.gmail.com';
    else if (/seznam\.cz|email\.cz|post\.cz|spoluzaci\.cz/i.test(dom)) host = 'imap.seznam.cz';
    else if (/outlook\.|hotmail\.|live\.|msn\./i.test(dom)) host = 'outlook.office365.com';
    else if (/icloud\.com|me\.com|mac\.com/i.test(dom)) host = 'imap.mail.me.com';
  }
  let pass = process.env.DOKLADY_IMAP_PASSWORD || '';
  if (host === 'imap.gmail.com') pass = pass.replace(/\s+/g, '');   // heslo aplikace Google se mezerami
  return { host, port: Number(process.env.DOKLADY_IMAP_PORT || 993), user, pass };
}
const maskUser = (u) => u.replace(/^(.{2}).*(@.*)$/, '$1•••$2');

/* ---------- Redis ---------- */
async function getJSON(cfg, key, fallback) {
  const raw = await store.redis(cfg, ['GET', key]);
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}
const setJSON = (cfg, key, v) => store.redis(cfg, ['SET', key, JSON.stringify(v)]);
async function getSettings(cfg) {
  const s = await getJSON(cfg, K.settings, {});
  return { extraKeywords: s.extraKeywords || [], ignoreSenders: s.ignoreSenders || [], trusted: s.trusted || [], notDoc: s.notDoc || [], watch: s.watch || [], updatedAt: s.updatedAt || null };
}
function emptyMonth(m) {
  return { month: m, items: [], seen: {}, scanned: 0, scannedAt: null, done: false, dismissed: [], downloaded: [], updatedAt: null };
}
async function getMonth(cfg, m) {
  const d = await getJSON(cfg, K.month(m), null);
  return d ? { ...emptyMonth(m), ...d } : emptyMonth(m);
}
async function saveMonth(cfg, d) { d.updatedAt = new Date().toISOString(); await setJSON(cfg, K.month(d.month), d); }
async function withLock(cfg, ttl, fn) {
  const token = crypto.randomBytes(6).toString('hex');
  const ok = await store.redis(cfg, ['SET', K.lock, token, 'NX', 'EX', String(ttl)]);
  if (ok !== 'OK') return { busy: true };
  try { return await fn(); } finally {
    const cur = await store.redis(cfg, ['GET', K.lock]);
    if (cur === token) await store.redis(cfg, ['DEL', K.lock]);
  }
}

/* ---------- soubory (z odkazů a ručně nahrané) ---------- */
async function putFile(cfg, buf) {
  const id = crypto.randomBytes(9).toString('hex');
  const b64 = buf.toString('base64');
  const n = Math.ceil(b64.length / CHUNK) || 1;
  for (let i = 0; i < n; i++) await store.redis(cfg, ['SET', K.file(id, i), b64.slice(i * CHUNK, (i + 1) * CHUNK)]);
  return { fid: id, chunks: n };
}
async function getFile(cfg, fid, chunks) {
  let b64 = '';
  for (let i = 0; i < chunks; i++) b64 += (await store.redis(cfg, ['GET', K.file(fid, i)])) || '';
  return Buffer.from(b64, 'base64');
}

/* ---------- datum v pražském čase ---------- */
const ymPrague = (d) => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit' }).formatToParts(d);
  return `${p.find((x) => x.type === 'year').value}-${p.find((x) => x.type === 'month').value}`;
};
const dayPrague = (d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', day: 'numeric' }).format(d));
function prevMonth(m) { let [y, mo] = m.split('-').map(Number); mo--; if (!mo) { mo = 12; y--; } return `${y}-${String(mo).padStart(2, '0')}`; }
function nextMonth(m) { let [y, mo] = m.split('-').map(Number); mo++; if (mo > 12) { mo = 1; y++; } return `${y}-${String(mo).padStart(2, '0')}`; }
const validMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));

/* ---------- struktura e-mailu ---------- */
function walk(node, out) {
  if (!node) return out;
  if (node.childNodes && node.childNodes.length) { node.childNodes.forEach((c) => walk(c, out)); return out; }
  const type = String(node.type || '').toLowerCase();
  const name = (node.dispositionParameters && node.dispositionParameters.filename) || (node.parameters && node.parameters.name) || '';
  // příloha = označená jako příloha, má název, nebo je to PDF/Word i bez názvu (vložené do e-mailu)
  const isAtt = node.disposition === 'attachment' || (!!name && !/^text\/(plain|html)$/.test(type)) || DOC_TYPES.test(type);
  const defName = type.includes('pdf') ? 'doklad.pdf' : type.includes('wordprocessingml') ? 'doklad.docx' : type.includes('msword') ? 'doklad.doc' : 'priloha';
  if (isAtt) out.atts.push({ part: node.part || '1', name: String(name || defName), type, size: node.size || 0 });
  else if (type === 'text/plain' || type === 'text/html') out.texts.push({ part: node.part || '1', type, size: node.size || 0, encoding: String(node.encoding || '').toLowerCase(), charset: (node.parameters && node.parameters.charset) || 'utf-8' });
  return out;
}
const isDoc = (a) => {
  if (/winmail\.dat|smime|signature\.asc|\.p7s$/i.test(a.name)) return false;
  if (/\.xml$/i.test(a.name)) return /isdoc|faktur|invoice|doklad/i.test(norm(a.name));
  return DOC_EXT.test(a.name) || DOC_TYPES.test(a.type);
};
const htmlToText = (h) => String(h).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/\s+/g, ' ');
function extractLinks(html, plain, base) {
  const out = [];
  const add = (href, text) => {
    href = String(href || '').trim().replace(/&amp;/g, '&');
    if (!href || href.startsWith('#')) return;
    try { href = new URL(href, base || undefined).toString(); } catch { return; }
    if (!/^https?:/i.test(href)) return;
    const hay = norm(`${text} ${decodeURIComponentSafe(href)}`);
    if (LINK_BAD.test(hay) || !LINK_WORDS.test(hay)) return;
    if (!out.some((l) => l.url === href)) out.push({ url: href, text: htmlToText(text).trim().slice(0, 80) });
  };
  String(html || '').replace(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, h, t) => { add(h, t); return ''; });
  if (!html) String(plain || '').replace(/https?:\/\/[^\s<>"')\]]+/gi, (u) => { add(u, ''); return ''; });
  return out;
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

/* ---------- odkazy: projít až 3 úrovně a najít soubor ---------- */
function hostAllowed(u) {
  if (process.env.DOKLADY_ALLOW_LOCAL === '1') return true;     // jen pro lokální test
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return false;
  }
  if (h.includes(':')) return false;                               // IPv6 adresy přímo nepouštět
  return true;
}
async function fetchWithTimeout(url, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { redirect: 'follow', signal: ctl.signal, headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      Accept: 'text/html,application/pdf,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'cs,en;q=0.8' } });
  } finally { clearTimeout(t); }
}
function fileNameFrom(res, url) {
  const cd = res.headers.get('content-disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="?([^";]+)"?/i);
  if (m) return decodeURIComponentSafe(m[1]).trim();
  const last = decodeURIComponentSafe(new URL(url).pathname.split('/').pop() || '');
  return last || 'doklad.pdf';
}
async function followLinks(links, deadline, extra) {
  const tried = new Set();
  let fetches = 0, fallback = null;
  async function visit(url, depth) {
    if (fetches >= 8 || Date.now() > deadline || tried.has(url)) return null;
    tried.add(url);
    let u; try { u = new URL(url); } catch { return null; }
    if (!/^https?:$/.test(u.protocol) || !hostAllowed(u)) return null;
    fetches++;
    let res;
    try { res = await fetchWithTimeout(url, Math.max(2000, Math.min(9000, deadline - Date.now()))); } catch { return null; }
    if (!res.ok) return null;
    try { if (!hostAllowed(new URL(res.url))) return null; } catch { return null; }
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const cd = (res.headers.get('content-disposition') || '').toLowerCase();
    const name = fileNameFrom(res, res.url || url);
    const looksFile = /pdf|msword|officedocument|isdoc/.test(type) || cd.includes('attachment') || /octet-stream/.test(type);
    if (looksFile) {
      const len = Number(res.headers.get('content-length') || 0);
      if (len > MAX_FILE) return { tooBig: true, url };
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_FILE) return { tooBig: true, url };
      const isPdf = buf.slice(0, 5).toString() === '%PDF-';
      const isZipDoc = buf.slice(0, 2).toString() === 'PK' && /\.(docx|isdocx)$/i.test(name);
      const isDocOld = buf.slice(0, 4).toString('hex') === 'd0cf11e0';
      if (!isPdf && !isZipDoc && !isDocOld) return null;
      const fname = isPdf && !/\.pdf$/i.test(name) ? `${name.replace(/\.[a-z0-9]{1,5}$/i, '')}.pdf` : name;
      const j = judgeFile(buf, fname, extra);
      const r = { buf, name: fname, type: isPdf ? 'application/pdf' : (type || 'application/octet-stream'), url: res.url || url, ...j, good: !!(j.kw && j.party) };
      if (r.good) return r;
      if (!fallback || (r.kw && !fallback.kw)) fallback = r;
      return null;
    }
    if (!/html/.test(type) || depth >= 3) return null;
    const html = (await res.text()).slice(0, 600000);
    const inner = extractLinks(html, '', res.url || url);
    // přímé odkazy na .pdf mají přednost
    inner.sort((a, b) => Number(/\.pdf(\?|$)/i.test(b.url)) - Number(/\.pdf(\?|$)/i.test(a.url)));
    for (const l of inner.slice(0, 4)) {
      const r = await visit(l.url, depth + 1);
      if (r) return r;
    }
    return null;
  }
  for (const l of links.slice(0, 5)) {
    const r = await visit(l.url, 1);
    if (r && (r.good || r.tooBig)) return r;
  }
  return fallback;
}

/* ---------- výběr složek ---------- */
const SKIP_USE = ['\\Sent', '\\Drafts', '\\Trash', '\\Flagged', '\\Important'];
const SKIP_NAME = /^(sent|sent items|sent mail|odeslan|odeslana posta|drafts?|koncept|trash|kos|deleted|deleted items|smazan|outbox|k odeslani)/;
function pickFolders(list) {
  const usable = list.filter((f) => !(f.flags && (f.flags.has ? f.flags.has('\\Noselect') : (f.flags || []).includes('\\Noselect'))));
  const all = usable.find((f) => f.specialUse === '\\All');
  if (all) return [all, ...usable.filter((f) => f.specialUse === '\\Junk')];      // Gmail: Všechny zprávy + Spam
  return usable.filter((f) => {
    if (SKIP_USE.includes(f.specialUse) || f.specialUse === '\\All') return false;
    const leaf = norm(String(f.path).split(f.delimiter || '/').pop());
    return !SKIP_NAME.test(leaf);
  });
}

/* ---------- prohledání měsíce ---------- */
const idOf = (msgId, folder, uv, uid) => crypto.createHash('sha1').update(msgId || `${folder}|${uv}|${uid}`).digest('hex').slice(0, 16);
const addrOf = (a) => (a && a[0] && (a[0].address || '')) || '';
const nameOf = (a) => (a && a[0] && (a[0].name || a[0].address || '')) || '';
const senderKey = (addr) => {
  const a = String(addr || '').toLowerCase();
  const d = a.split('@')[1] || '';
  return /^(gmail|seznam|email|centrum|post|outlook|hotmail|icloud|yahoo|volny|atlas|tiscali)\./.test(d) ? a : d;
};

/** Seznam odesílatelů: e-mail, doména (i subdomény) nebo *@doména */
function inList(list, from) {
  const f = String(from || '').toLowerCase();
  if (!f) return false;
  return (list || []).some((s) => {
    const n = String(s).toLowerCase().trim().replace(/^\*@/, '').replace(/^@/, '');
    if (!n) return false;
    if (n.includes('@')) return f === n;
    const dom = f.split('@')[1] || '';
    return dom === n || dom.endsWith('.' + n);
  });
}
const isIgnored = (settings, from) => inList(settings.ignoreSenders, from);

/* ---------- obsah přílohy ---------- */
// slova, která na 1. straně PDF/DOCX znamenají doklad
const DOC_WORDS = /faktur|danov\w* doklad|zjednodusen\w* danov|opravn\w* danov|invoice|rechnung|uctenk|paragon|dobropis|credit note|pro ?forma|zalohov\w* (list|faktur)|vyuctovan|receipt|isdoc|hoa don/;
// jedna ze stran musí být Lyvus Marketing s.r.o. (CZ01977750) nebo Lyvus Properties s.r.o. (CZ19172699)
const PARTIES = [
  { re: /01977750|lyvusmarketing/, name: 'Lyvus Marketing s.r.o.' },
  { re: /19172699|lyvusproperties/, name: 'Lyvus Properties s.r.o.' },
];
/** Posouzení souboru: klíčové slovo a strana Lyvus na první stránce */
// tolerantní varianty (když písmo PDF nemá správně zakódovanou diakritiku: „vy?tov?n?“)
const DOC_WORDS_LOOSE = /f\W?a\W?k\W?t\W?u\W?r|vy.{0,3}tov.{0,2}n|da.{0,2}ov.{0,4}doklad|.{0,2}ctenk|invoice|rechnung/;
function findKw(n, extra) {
  let kw = (n.match(DOC_WORDS) || [])[0] || '';
  if (!kw) for (const w of extra || []) { const x = norm(w).trim(); if (x && n.includes(x)) { kw = x; break; } }
  if (!kw) { const m = n.match(DOC_WORDS_LOOSE); if (m) kw = /vy/.test(m[0]) ? 'vyuctovani' : /da/.test(m[0]) ? 'danovy doklad' : /ctenk/.test(m[0]) ? 'uctenka' : /invoice/.test(m[0]) ? 'invoice' : /rechnung/.test(m[0]) ? 'rechnung' : 'faktura'; }
  return kw;
}
function judgeFile(buf, name, extra) {
  const t = docText(buf, name, { firstPage: true, all: true });
  const n = norm(t.text);
  const flat = n.replace(/[\s.\-_/,]+/g, '');
  const isIsdoc = /\.(isdoc|isdocx)$/i.test(name) || /isdoc\.cz|<invoice[^>]*isdoc/i.test(t.text.slice(0, 3000));
  const kw = findKw(n, extra) || (isIsdoc ? 'isdoc' : '');
  const party = PARTIES.find((p) => p.re.test(flat));
  // celý dokument (když na 1. straně nic) – jen kvůli kontrole, nestahuje se automaticky
  let anyKw = '', anyParty = '';
  if (!(kw && party) && t.all) {
    const na = norm(t.all);
    anyKw = findKw(na, extra);
    const pa = PARTIES.find((p) => p.re.test(na.replace(/[\s.\-_/,]+/g, '')));
    anyParty = pa ? pa.name : '';
  }
  return { kw, party: party ? party.name : '', anyKw, anyParty, isdoc: isIsdoc, readable: t.readable || !!kw || !!party };
}
async function analyzeDocs(client, uid, docs, ctx) {
  const out = [];
  for (const d of docs.slice(0, 6)) {
    if (Date.now() > ctx.hard) { out.push({ doc: d, readable: false, skipped: true }); continue; }
    if (d.size > 5600000) { out.push({ doc: d, readable: false, tooBig: true }); continue; }
    try {
      const { content } = await client.download(uid, d.part, { uid: true, maxBytes: 4200000 });
      const chunks = []; let n = 0;
      for await (const c of content) { chunks.push(c); n += c.length; if (n > 4200000) break; }
      out.push({ doc: d, ...judgeFile(Buffer.concat(chunks), d.name, ctx.settings.extraKeywords) });
    } catch { out.push({ doc: d, readable: false }); }
  }
  return out;
}

function decodePart(buf, t) {
  if (!buf) return '';
  let b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (t.encoding === 'base64') b = Buffer.from(b.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  else if (t.encoding === 'quoted-printable') {
    const q = b.toString('latin1').replace(/=\r?\n/g, '');
    const out = [];
    for (let i = 0; i < q.length; i++) {
      if (q[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(q.substr(i + 1, 2))) { out.push(parseInt(q.substr(i + 1, 2), 16)); i += 2; } else out.push(q.charCodeAt(i) & 255);
    }
    b = Buffer.from(out);
  }
  try { return new TextDecoder(String(t.charset || 'utf-8').toLowerCase(), { fatal: false }).decode(b); } catch { return b.toString('utf8'); }
}
/** Texty více e-mailů najednou (místo jednoho dotazu na každý e-mail). Vrací Map uid → {html, plain}. */
async function bulkTexts(client, wants) {
  const out = new Map();
  const groups = new Map();
  for (const w of wants) { const k = w.parts.map((p) => p.part).join(','); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(w); }
  for (const [, list] of groups) {
    const parts = list[0].parts;
    const byUid = new Map(list.map((w) => [w.uid, w]));
    const tryFetch = async (spec) => {
      for await (const msg of client.fetch(list.map((w) => w.uid), { uid: true, bodyParts: spec }, { uid: true })) {
        const w = byUid.get(msg.uid);
        if (!w || !msg.bodyParts) continue;
        const get = (k) => msg.bodyParts.get(k) || msg.bodyParts.get(String(k).toLowerCase())
          || Array.from(msg.bodyParts.entries()).find(([key]) => String(key).replace(/[^0-9.]/g, '') === k)?.[1];
        const r = { html: '', plain: '' };
        w.parts.forEach((t) => { const txt = decodePart(get(t.part), t); if (t.type === 'text/html') r.html += txt; else r.plain += txt; });
        out.set(msg.uid, r);
      }
    };
    try { await tryFetch(parts.map((t) => ({ key: t.part, start: 0, maxLength: 300000 }))); }
    catch {
      try { await tryFetch(parts.map((t) => t.part)); } catch { /* zbytek se dočte po jednom */ }
    }
  }
  return out;
}

async function readText(client, uid, t) {
  if (t.size > 400000) return '';
  try {
    const { content } = await client.download(uid, t.part, { uid: true, maxBytes: 400000 });
    const chunks = [];
    for await (const c of content) chunks.push(c);
    return Buffer.concat(chunks).toString('utf8');
  } catch { return ''; }
}

const KW_SHOW = [[/^faktur/, 'faktura'], [/^uctenk/, 'účtenka'], [/^vyuctovan/, 'vyúčtování'], [/danov\w* doklad/, 'daňový doklad'], [/^doklad/, 'doklad'], [/^dobropis/, 'dobropis'], [/^invoice/, 'invoice'], [/^receipt/, 'receipt'], [/^rechnung/, 'Rechnung'], [/zjednodusen/, 'zjednodušený daňový doklad'], [/opravn/, 'opravný daňový doklad']];
const show = (k) => { const f = KW_SHOW.find(([re]) => re.test(String(k || ''))); return f ? f[1] : k; };
const STRONG_LINK = /faktur|doklad|invoice|uctenk|vyuctovan|receipt|rechnung|isdoc/;
async function classify(client, msg, folder, uv, ctx, pre) {
  const env = msg.envelope || {};
  const from = addrOf(env.from), fromName = nameOf(env.from);
  const subject = env.subject || '';
  const parts = walk(msg.bodyStructure, { atts: [], texts: [] });
  const docs = parts.atts.filter(isDoc);
  const hdr = msg.headers ? msg.headers.toString('utf8').toLowerCase() : '';
  const bulk = /list-unsubscribe|precedence:\s*(bulk|list)/.test(hdr);
  if (ctx.stats && !ctx.noRetry) {
    const st0 = ctx.stats; st0.ext = st0.ext || {};
    st0.mails = (st0.mails || 0) + 1;
    if (parts.atts.length) st0.withAtts = (st0.withAtts || 0) + 1;
    for (const a of parts.atts) { const e = ((a.name.match(/\.([a-z0-9]{1,6})$/i) || [])[1] || a.type || '?').toLowerCase(); st0.ext[e] = (st0.ext[e] || 0) + 1; }
  }
  const watched = inList(ctx.settings.watch, from);                                 // ⭐ sledovaný odesílatel – nic neignorovat
  if (!watched && isIgnored(ctx.settings, from)) return null;                       // výjimka – vůbec nehledat
  const extra = ctx.settings.extraKeywords;
  const subjKw = kwMatch(subject, STRONG, extra) || kwMatch(docs.map((d) => d.name).join(' '), STRONG, extra);

  const item = {
    id: idOf(env.messageId, folder, uv, msg.uid), msgId: env.messageId || '', folder, uv, uid: msg.uid,
    date: new Date(msg.internalDate || env.date || Date.now()).toISOString(),
    from, fromName, key: senderKey(from), subject: String(subject).slice(0, 300),
    kw: subjKw || '', where: subjKw ? 'předmět/název přílohy' : '', docs: [], links: [], status: 'check', reason: '', cv: CV, watched,
  };
  const asDoc = (d) => ({ src: 'mail', part: d.part, name: d.name, type: d.type, size: d.size });

  // 1) každá příloha PDF/DOC/DOCX: klíčové slovo + Lyvus na první stránce
  const an = docs.length ? await analyzeDocs(client, msg.uid, docs, ctx) : [];
  if (an.some((a) => a.skipped)) {
    if (!ctx.noRetry) {
      if (ctx.stats) { ctx.stats.mails--; if (parts.atts.length) ctx.stats.withAtts--; for (const a of parts.atts) { const e = ((a.name.match(/\.([a-z0-9]{1,6})$/i) || [])[1] || a.type || '?').toLowerCase(); ctx.stats.ext[e]--; } }
      return { retry: true };
    }                                         // nestihlo se → e-mail projít v dalším kroku
    // ani na celý krok se nevešlo → nic neignorovat, dát ke kontrole
    item.docs = an.filter((a) => a.skipped).map((a) => asDoc(a.doc));
    item.reason = 'Přílohy se nestihly zkontrolovat (velké nebo pomalé) – ověřte';
    return item;
  }
  const st = ctx.stats;
  if (st) {
    if (docs.length) st.withDocs++;
    for (const a of an) {
      st.docs++;
      if (a.kw && a.party) st.both++;
      else if (a.kw) st.kwOnly++;
      else if (a.party) st.partyOnly++;
      else if (a.readable) st.neither++;
      else st.unreadable++;
      if (!(a.kw && a.party) && (a.kw || a.party || !a.readable) && st.samples.length < 40) {
        st.samples.push({ date: new Date(msg.internalDate || Date.now()).toISOString(), from, subject: String(subject).slice(0, 120), file: a.doc.name,
          why: a.kw ? `je tam „${show(a.kw)}“, ale chybí Lyvus` : a.party ? `je tam ${a.party}, ale chybí slovo dokladu` : a.tooBig ? 'příliš velký soubor' : 'PDF nejde přečíst (sken / zašifrované / nečitelné písmo)' });
      }
    }
  }
  let good = an.filter((a) => a.kw && a.party);
  // faktura přišla i jako ISDOC → stáhnout jen ISDOC, PDF vynechat
  if (good.some((a) => a.isdoc)) good = good.filter((a) => a.isdoc);
  if (good.length) {
    item.docs = good.map((a) => asDoc(a.doc));
    item.status = 'ok'; item.kw = good[0].kw; item.where = '1. strana přílohy'; item.party = good[0].party;
    item.reason = good[0].isdoc ? `ISDOC (elektronická faktura) · ${good[0].party}${an.some((x) => !x.isdoc) ? ' · PDF vynecháno' : ''}` : `Na 1. straně: „${show(good[0].kw)}“ · ${good[0].party}`;
    return item;
  }

  // 2) text e-mailu
  let html = '', plain = '';
  if (pre) { html = pre.html; plain = pre.plain; }
  else for (const t of parts.texts.slice(0, 3)) { const x = await readText(client, msg.uid, t); if (t.type === 'text/html') html += x; else plain += x; }
  const bodyKw = kwMatch(`${plain} ${htmlToText(html)}`, BODY, extra);
  const kw = subjKw || bodyKw;
  if (!item.kw && bodyKw) { item.kw = bodyKw; item.where = 'text e-mailu'; }

  // 3) odkazy v e-mailu (u e-mailu bez klíčového slova jen odkazy přímo se slovem faktura/doklad…)
  let links = extractLinks(html, plain);
  if (!kw && !watched) links = links.filter((l) => STRONG_LINK.test(norm(`${l.text} ${decodeURIComponentSafe(l.url)}`)));
  item.links = links.slice(0, 6);
  let found = null;
  if (links.length) {
    found = await followLinks(links, Math.min(ctx.hard, Date.now() + 20000), extra);
    if (found && found.good) {
      item.docs = [{ src: 'link', url: found.url, name: found.name, type: found.type, size: found.buf.length }];   // jen záznam, soubor se neukládá
      item.status = 'ok'; item.kw = found.kw; item.where = 'odkaz v e-mailu'; item.party = found.party;
      item.reason = `Staženo z odkazu · „${show(found.kw)}“ · ${found.party}`;
      return item;
    }
  }

  // 3b) slovo dokladu + Lyvus jsou v dokumentu, ale ne na 1. straně → ke kontrole (nic neztratit)
  const deep = an.filter((a) => !(a.kw && a.party) && (a.kw || a.anyKw) && (a.party || a.anyParty));
  if (deep.length) {
    item.docs = deep.map((a) => asDoc(a.doc));
    item.party = deep[0].party || deep[0].anyParty;
    item.reason = `Slovo „${show(deep[0].kw || deep[0].anyKw)}“ a ${item.party} jsou v dokumentu, ale ne obojí na 1. straně – ověřte`;
    return item;
  }

  // 4) co dál: bez zmínky o dokladu v e-mailu se vše ostatní ignoruje
  if (watched) {
    // sledovaný odesílatel: cokoli, co nesplnilo obě podmínky, jde ke kontrole
    const why = (a) => (a.kw && !a.party ? 'je tam slovo dokladu, ale chybí Lyvus' : a.party && !a.kw ? 'je tam Lyvus, ale chybí slovo dokladu' : a.readable ? 'bez slova dokladu i Lyvus' : 'nejde přečíst');
    if (an.length) {
      item.docs = an.map((a) => asDoc(a.doc));
      item.reason = `⭐ Sledovaný odesílatel – příloha ${why(an[0])}, ověřte`;
      return item;
    }
    if (found && found.buf) {
      item.docs = [{ src: 'link', url: found.url, name: found.name, type: found.type, size: found.buf.length }];
      item.reason = `⭐ Sledovaný odesílatel – soubor z odkazu ${why(found)}, ověřte`;
      return item;
    }
    const pdfLinks = links.filter(isPdfLink);
    if (pdfLinks.length) { item.links = pdfLinks.slice(0, 6); item.status = 'link'; item.reason = '⭐ Sledovaný odesílatel – odkaz na PDF/stažení se nepodařilo otevřít (pravděpodobně přihlášení), otevřete a ověřte'; return item; }
    return null;
  }
  if (!kw) return null;
  const unread = an.filter((a) => !a.readable);
  if (unread.length && inList(ctx.settings.trusted, from)) {
    item.docs = unread.map((a) => asDoc(a.doc)); item.status = 'ok'; item.reason = 'Potvrzený dodavatel (přílohu nejde přečíst)';
    return item;
  }
  if (unread.length) {
    item.docs = unread.map((a) => asDoc(a.doc));
    item.reason = unread.some((a) => a.tooBig) ? `E-mail zmiňuje „${show(kw)}“, příloha je příliš velká na kontrolu – ověřte ji` : `E-mail zmiňuje „${show(kw)}“, ale přílohu nejde přečíst (sken nebo zašifrované PDF) – ověřte ji`;
    item.status = inList(ctx.settings.notDoc, from) ? 'other' : 'check';
    return item;
  }
  const otherParty = an.filter((a) => a.kw && !a.party);
  if (otherParty.length || (found && found.kw && !found.party)) {
    item.docs = otherParty.map((a) => asDoc(a.doc));
    item.status = 'other'; item.reason = 'Doklad není na Lyvus Marketing ani Lyvus Properties (jiný odběratel) – ignorováno';
    return item;
  }
  // soubor z odkazu, který nejde přečíst → ověřit (čitelný bez slova dokladu a Lyvus = není to náš doklad)
  if (found && found.buf && !found.readable) {
    item.docs = [{ src: 'link', url: found.url, name: found.name, type: found.type, size: found.buf.length }];
    item.status = 'check';
    item.reason = `E-mail zmiňuje „${show(kw)}“, soubor z odkazu nejde přečíst (sken) – ověřte`;
    return item;
  }
  // odkaz přímo na PDF / stažení dokladu, který se nepodařilo otevřít (přihlášení)
  const pdfLinks = links.filter(isPdfLink);
  if (pdfLinks.length && !(found && found.buf)) {
    item.links = pdfLinks.slice(0, 6);
    item.status = 'link';
    item.reason = found && found.tooBig ? 'Soubor za odkazem je větší než 4 MB – stáhněte ho ručně' : `E-mail zmiňuje „${show(kw)}“, odkaz na PDF se nepodařilo otevřít (pravděpodobně přihlášení) – otevřete, stáhněte a nahrajte`;
    return item;
  }
  return null;   // bez souboru a bez odkazu na PDF → nic k ověření
}
/** Odkaz vede přímo na PDF nebo stažení dokladu */
function isPdfLink(l) {
  const h = norm(`${l.text} ${decodeURIComponentSafe(l.url)}`);
  return /\.pdf(\b|$)|\bpdf\b|stahn|stazen|download|isdoc/.test(h);
}

async function scanMonth(cfg, m, budgetMs) {
  const t0 = Date.now();
  const deadline = t0 + budgetMs;
  const mc = mailConfig();
  if (!mc.host || !mc.user || !mc.pass) return { ok: false, error: 'not_configured' };
  const { ImapFlow } = require('imapflow');
  const settings = await getSettings(cfg);
  const d = await getMonth(cfg, m);
  const byId = new Map(d.items.map((x) => [x.id, x]));
  d.stats = d.stats || { mails: 0, withAtts: 0, ext: {}, withDocs: 0, docs: 0, both: 0, kwOnly: 0, partyOnly: 0, neither: 0, unreadable: 0, samples: [] };
  const gone = new Set((d.downloaded || []).map((x) => x.id));   // už stažené a smazané – znovu nenabízet
  const ctx = { cfg, settings, deadline, hard: Math.max(deadline, t0 + Number(process.env.DOKLADY_HARD_MS || 48000)), stats: d.stats };
  const [y, mo] = m.split('-').map(Number);
  const since = new Date(Date.UTC(y, mo - 1, 1) - 86400000);
  const before = new Date(Date.UTC(y, mo, 1) + 86400000);
  const client = new ImapFlow({ host: mc.host, port: mc.port, secure: mc.port === 993, auth: { user: mc.user, pass: mc.pass }, logger: false, socketTimeout: 60000 });
  let finished = true, added = 0, scannedNow = 0;
  try {
    await client.connect();
    const folders = pickFolders(await client.list());
    d.folders = folders.map((f) => f.path);
    // nejdřív spočítat, kolik e-mailů období má (kvůli ukazateli průběhu)
    d.total = d.total || {};
    if (!d.totalAt || Date.now() - new Date(d.totalAt).getTime() > 10 * 60000) {
      for (const f of folders) {
        const l = await client.getMailboxLock(f.path, { readOnly: true });
        try { d.total[`${f.path}|${client.mailbox.uidValidity || ''}`] = ((await client.search({ since, before }, { uid: true })) || []).length; } finally { l.release(); }
      }
      d.totalAt = new Date().toISOString();
    }
    for (const f of folders) {
      if (Date.now() > deadline) { finished = false; break; }
      const lock = await client.getMailboxLock(f.path, { readOnly: true });
      try {
        const uv = String(client.mailbox.uidValidity || '');
        const key = `${f.path}|${uv}`;
        const seen = new Set(d.seen[key] || []);
        // starší položky „ke kontrole“ posoudit znovu novým rozpoznáním
        const old = d.items.filter((x) => x.folder === f.path && String(x.uv) === uv && !x.user && !x.manual && (x.cv || 1) < CV && x.uid);
        for (let i = 0; i < old.length && Date.now() < deadline; i += 20) {
          const part = old.slice(i, i + 20);
          const msgs = [];
          for await (const msg of client.fetch(part.map((x) => x.uid), { uid: true, envelope: true, bodyStructure: true, internalDate: true, headers: ['list-unsubscribe', 'precedence'] }, { uid: true })) msgs.push(msg);
          for (const msg of msgs) {
            if (Date.now() > deadline) { finished = false; break; }
            const it = await classify(client, msg, f.path, uv, ctx);
            if (it && it.retry) { finished = false; break; }
            const idx = d.items.findIndex((x) => x.folder === f.path && x.uid === msg.uid && !x.user);
            if (idx >= 0) {
              // dříve uložené soubory z odkazů smazat z databáze (už se neukládají)
              for (const z of d.items[idx].docs || []) if (z.src === 'store' && !z.manual && z.fid) for (let c = 0; c < (z.chunks || 1); c++) await store.redis(cfg, ['DEL', K.file(z.fid, c)]);
              if (it) d.items[idx] = { ...it, id: d.items[idx].id }; else d.items.splice(idx, 1);
            }
          }
          part.forEach((x) => { const cur = d.items.find((y) => y.id === x.id); if (cur && (cur.cv || 1) < CV && !msgs.some((mm) => mm.uid === x.uid)) cur.cv = CV; });
        }
        if (old.some((x) => { const c = d.items.find((y) => y.id === x.id); return c && c.cv !== CV; })) finished = false;
        const uids = ((await client.search({ since, before }, { uid: true })) || []).filter((u) => !seen.has(u));
        for (let i = 0; i < uids.length; i += 25) {
          if (Date.now() > deadline) { finished = false; break; }
          const batch = [];
          for await (const msg of client.fetch(uids.slice(i, i + 25), { uid: true, envelope: true, bodyStructure: true, internalDate: true, labels: true, headers: ['list-unsubscribe', 'precedence'] }, { uid: true })) batch.push(msg);
          // texty potřebných e-mailů načíst najednou
          const wants = [];
          for (const msg of batch) {
            const from = addrOf(msg.envelope && msg.envelope.from);
            if (isIgnored(settings, from)) continue;
            const pp = walk(msg.bodyStructure, { atts: [], texts: [] });
            const hasDoc = pp.atts.some(isDoc);
            const strong = kwMatch((msg.envelope && msg.envelope.subject) || '', STRONG, settings.extraKeywords);
            const texts = pp.texts.filter((t) => t.size <= 400000).slice(0, 3);
            if (texts.length) wants.push({ uid: msg.uid, parts: texts });
          }
          const pre = wants.length ? await bulkTexts(client, wants) : new Map();
          for (const msg of batch) {
            if (Date.now() > deadline) { finished = false; break; }
            const when = new Date(msg.internalDate || (msg.envelope && msg.envelope.date) || 0);
            const own = ymPrague(when) === m;
            const sentByMe = msg.labels && (msg.labels.has ? msg.labels.has('\\Sent') : false) && !(msg.labels.has && msg.labels.has('\\Inbox'));
            const pid = idOf(msg.envelope && msg.envelope.messageId, f.path, uv, msg.uid);
            if (own && !sentByMe && !gone.has(pid)) {
              const prev = byId.get(pid);
              if (prev && (prev.user || prev.manual)) { /* vaše rozhodnutí zůstává */ }
              else {
                let it = await classify(client, msg, f.path, uv, ctx, pre.get(msg.uid));
                if (it && it.retry && scannedNow === 0) { ctx.noRetry = true; ctx.hard = Date.now() + 40000; it = await classify(client, msg, f.path, uv, ctx, pre.get(msg.uid)); ctx.noRetry = false; }
                if (it && it.retry) { finished = false; break; }
                if (it && prev) { const i = d.items.indexOf(prev); d.items[i] = { ...it, id: prev.id }; byId.set(prev.id, d.items[i]); }   // duplikát → přepsat
                else if (it && !byId.has(it.id)) { byId.set(it.id, it); d.items.push(it); added++; }
                else if (!it && prev) { d.items.splice(d.items.indexOf(prev), 1); byId.delete(prev.id); }                       // už nesplňuje → odebrat
              }
            }
            seen.add(msg.uid);
            if (own) { d.scanned++; scannedNow++; }
          }
          d.seen[key] = Array.from(seen);
          if (!finished) break;
        }
        d.seen[key] = Array.from(seen);
      } finally { lock.release(); }
      if (!finished) break;
    }
  } finally {
    try { await client.logout(); } catch { /* ignore */ }
  }
  d.done = finished;
  d.scannedAt = new Date().toISOString();
  d.items.sort((a, b) => a.date.localeCompare(b.date));
  await saveMonth(cfg, d);
  const seenN = Object.values(d.seen).reduce((a, v) => a + v.length, 0);
  const totalN = Object.values(d.total || {}).reduce((a, v) => a + v, 0);
  return { ok: true, done: finished, added, scannedNow, scanned: d.scanned, items: d.items.length,
    progress: { seen: Math.min(seenN, totalN || seenN), total: totalN || seenN }, found: d.items.filter((x) => x.status === 'ok').length };
}

/* ---------- přehled měsíce ---------- */
const OPEN = ['link', 'check'];
async function monthView(cfg, m) {
  const d = await getMonth(cfg, m);
  // pravidelní dodavatelé: doklad ve 2 ze 3 předchozích měsíců
  const counts = new Map(), names = new Map();
  let pm = m;
  for (let i = 0; i < 3; i++) {
    pm = prevMonth(pm);
    const p = await getJSON(cfg, K.month(pm), null);
    if (!p) continue;
    const keys = new Set();
    (p.items || []).filter((x) => x.status === 'ok' && x.key).forEach((x) => { keys.add(x.key); names.set(x.key, x.fromName || x.from); });
    (p.downloaded || []).filter((x) => x.key).forEach((x) => { keys.add(x.key); names.set(x.key, x.name || x.key); });
    keys.forEach((k) => counts.set(k, (counts.get(k) || 0) + 1));
  }
  const have = new Set([...d.items.filter((x) => x.status === 'ok').map((x) => x.key), ...(d.downloaded || []).map((x) => x.key)]);
  const missing = Array.from(counts.entries()).filter(([k, n]) => n >= 2 && !have.has(k) && !(d.dismissed || []).includes(k))
    .map(([k]) => ({ key: k, name: names.get(k) || k, month: m }));
  // ⭐ sledovaní odesílatelé: za uplynulý měsíc musí přijít doklad
  if (m < ymPrague(new Date()) && d.scannedAt) {
    const settings = await getSettings(cfg);
    const okFrom = [...d.items.filter((x) => x.status === 'ok' || OPEN.includes(x.status)).map((x) => x.from || ''), ...(d.downloaded || []).map((x) => x.from || (String(x.key).includes('@') ? x.key : `x@${x.key}`))];
    for (const w of settings.watch) {
      const key = String(w).toLowerCase();
      if ((d.dismissed || []).includes(key) || missing.some((x) => x.key === key)) continue;
      if (!okFrom.some((f) => inList([key], f))) missing.push({ key, name: `⭐ ${w}`, month: m, watched: true });
    }
  }
  const open = d.items.filter((x) => OPEN.includes(x.status)).length;
  return {
    month: m, items: d.items.map((x) => ({ ...x, month: m })), scanned: d.scanned, scannedAt: d.scannedAt, done: d.done, folders: d.folders || [],
    missing, open, docs: d.items.filter((x) => x.status === 'ok').reduce((s, x) => s + x.docs.length, 0),
    complete: d.done && !!d.scannedAt && open === 0 && missing.length === 0, updatedAt: d.updatedAt,
    downloaded: (d.downloaded || []).reduce((a, x) => a + (x.n || 1), 0),
    stats: d.stats || null,
  };
}

const dateValid = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s + 'T12:00:00Z'));
const datePrague = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
/** Přehled za období od–do (data RRRR-MM-DD): spojí měsíce, položky ořízne podle data doručení. */
async function periodView(cfg, from, to) {
  if (from > to) [from, to] = [to, from];
  const months = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7) && months.length < 36; m = nextMonth(m)) months.push(m);
  const views = await Promise.all(months.map((m) => monthView(cfg, m)));
  const fullMonth = (m) => from <= `${m}-01` && to >= `${m}-31`;
  const inRange = (x) => { const d = datePrague(x.date); return d >= from && d <= to; };
  const items = [];
  views.forEach((v) => v.items.forEach((x) => { if (x.manual || x.movedFrom || fullMonth(v.month) || inRange(x)) items.push(x); }));
  items.sort((a, b) => a.date.localeCompare(b.date));
  const missing = views.flatMap((v) => v.missing);
  const open = items.filter((x) => OPEN.includes(x.status)).length;
  const scannedAts = views.map((v) => v.scannedAt).filter(Boolean).sort();
  const done = views.every((v) => v.done && v.scannedAt);
  return {
    period: { from, to, months }, month: months[months.length - 1], items, missing, open,
    scanned: views.reduce((s, v) => s + (v.scanned || 0), 0), scannedAt: scannedAts[0] || null, done,
    folders: Array.from(new Set(views.flatMap((v) => v.folders))),
    docs: items.filter((x) => x.status === 'ok').reduce((s, x) => s + x.docs.length, 0),
    complete: done && open === 0 && missing.length === 0,
    downloaded: views.reduce((a, v) => a + (v.downloaded || 0), 0),
    stats: views.reduce((acc, v) => {
      if (!v.stats) return acc;
      const r = acc || { mails: 0, withAtts: 0, ext: {}, withDocs: 0, docs: 0, both: 0, kwOnly: 0, partyOnly: 0, neither: 0, unreadable: 0, samples: [] };
      for (const k of ['mails', 'withAtts', 'withDocs', 'docs', 'both', 'kwOnly', 'partyOnly', 'neither', 'unreadable']) r[k] += v.stats[k] || 0;
      for (const [e, n] of Object.entries(v.stats.ext || {})) r.ext[e] = (r.ext[e] || 0) + n;
      r.samples = r.samples.concat(v.stats.samples || []).slice(0, 60);
      return r;
    }, null),
    monthsState: views.map((v) => ({ month: v.month, scannedAt: v.scannedAt, done: v.done, complete: v.complete, open: v.open, missing: v.missing.length })),
  };
}

async function summary(cfg) {
  const now = new Date();
  const cur = ymPrague(now), prev = prevMonth(cur);
  const status = await getJSON(cfg, K.status, {});
  const mc = mailConfig();
  const pv = await monthView(cfg, prev);
  const cv = await getMonth(cfg, cur);
  const lastRunAge = status.lastRun ? (Date.now() - new Date(status.lastRun).getTime()) / 86400000 : null;
  return {
    configured: !!(mc.host && mc.user && mc.pass),
    prev: { month: prev, open: pv.open, missing: pv.missing.length, docs: pv.docs, complete: pv.complete, scannedAt: pv.scannedAt, done: pv.done },
    cur: { month: cur, docs: cv.items.filter((x) => x.status === 'ok').reduce((s, x) => s + x.docs.length, 0), open: cv.items.filter((x) => OPEN.includes(x.status)).length },
    lastRun: status.lastRun || null, lastOk: status.ok !== false, lastError: status.error || '',
    stale: lastRunAge !== null && lastRunAge > 2,
  };
}

/* ---------- stažení jednoho souboru ---------- */
async function fileOut(cfg, res, m, id, idx) {
  const d = await getMonth(cfg, m);
  const it = d.items.find((x) => x.id === id);
  const doc = it && it.docs[Number(idx)];
  if (!doc) return res.status(404).json({ error: 'not_found' });
  let buf;
  if (doc.src === 'store') buf = await getFile(cfg, doc.fid, doc.chunks);
  else if (doc.src === 'link') {
    // soubor z odkazu se neukládá – stáhne se znovu z původní adresy
    let u; try { u = new URL(doc.url); } catch { return res.status(410).json({ error: 'gone', message: 'Odkaz na doklad je neplatný.' }); }
    if (!hostAllowed(u)) return res.status(410).json({ error: 'gone', message: 'Odkaz na doklad je neplatný.' });
    try {
      const r = await fetchWithTimeout(doc.url, 15000);
      if (!r.ok) throw new Error(String(r.status));
      buf = Buffer.from(await r.arrayBuffer());
    } catch { return res.status(410).json({ error: 'gone', message: 'Odkaz na doklad už nefunguje – otevřete e-mail a stáhněte doklad ručně.' }); }
    const head = buf.slice(0, 5).toString();
    if (buf.length > MAX_FILE) return res.status(413).json({ error: 'too_big', message: 'Soubor je větší než 4 MB – stáhněte ho přímo z e-mailu.' });
    if (head !== '%PDF-' && buf.slice(0, 2).toString() !== 'PK' && buf.slice(0, 4).toString('hex') !== 'd0cf11e0') return res.status(410).json({ error: 'gone', message: 'Odkaz už nevrací doklad (možná vypršel) – otevřete e-mail a stáhněte doklad ručně.' });
  }
  else {
    const mc = mailConfig();
    const { ImapFlow } = require('imapflow');
    const client = new ImapFlow({ host: mc.host, port: mc.port, secure: mc.port === 993, auth: { user: mc.user, pass: mc.pass }, logger: false });
    await client.connect();
    try {
      const lock = await client.getMailboxLock(it.folder, { readOnly: true });
      try {
        if (String(client.mailbox.uidValidity || '') !== String(it.uv)) return res.status(410).json({ error: 'gone', message: 'E-mail byl ve schránce přesunut nebo smazán.' });
        const { content } = await client.download(it.uid, doc.part, { uid: true });
        const chunks = []; let n = 0;
        for await (const c of content) { chunks.push(c); n += c.length; if (n > MAX_FILE) break; }
        buf = Buffer.concat(chunks);
        if (n > MAX_FILE) return res.status(413).json({ error: 'too_big', message: 'Soubor je větší než 4 MB – stáhněte ho přímo z e-mailu.' });
      } finally { lock.release(); }
    } finally { try { await client.logout(); } catch { /* ignore */ } }
  }
  const safe = String(doc.name || 'doklad').replace(/[^\w.\- ]+/g, '_');
  res.setHeader('Content-Type', doc.type && doc.type.includes('/') ? doc.type : 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(doc.name || 'doklad')}`);
  res.setHeader('Content-Length', String(buf.length));
  res.statusCode = 200;
  return res.end(buf);
}

/* ---------- úpravy ---------- */
async function mutate(cfg, m, fn) {
  const r = await withLock(cfg, 30, async () => {
    const d = await getMonth(cfg, m);
    const out = await fn(d);
    await saveMonth(cfg, d);
    return out || { ok: true };
  });
  return r.busy ? { busy: true } : r;
}

async function body(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : {};
}

async function runCron(cfg) {
  const now = new Date();
  const cur = ymPrague(now), prev = prevMonth(cur);
  const day = dayPrague(now);
  const out = { lastRun: now.toISOString(), ok: true, error: '', months: {} };
  try {
    const r = await withLock(cfg, 75, async () => {
      // předchozí měsíc: od 2. dne (zachytí i faktury z posledního dne) a opakovaně až do 25. (opožděné faktury)
      if (day >= 2 && day <= 25) out.months[prev] = await scanMonth(cfg, prev, 30000);
      out.months[cur] = await scanMonth(cfg, cur, 20000);
      return true;
    });
    if (r && r.busy) out.error = 'Právě probíhalo jiné prohledávání.';
    for (const v of Object.values(out.months)) if (v && v.ok === false) { out.ok = false; out.error = v.error === 'not_configured' ? 'Schránka není nastavená.' : v.error; }
  } catch (e) { out.ok = false; out.error = imapError(e); }
  await setJSON(cfg, K.status, out);
  return out;
}
function imapError(e) {
  const s = String((e && (e.responseText || e.message)) || e);
  if (/auth|login|credentials|password|invalid/i.test(s)) return 'Přihlášení ke schránce selhalo – zkontrolujte e-mail a heslo (u Gmailu heslo aplikace).';
  if (/ENOTFOUND|getaddrinfo/i.test(s)) return 'Server schránky nebyl nalezen – zkontrolujte DOKLADY_IMAP_HOST.';
  if (/timeout|ETIMEDOUT/i.test(s)) return 'Schránka neodpověděla včas – zkusím to znovu.';
  return s.slice(0, 200);
}
function cronOk(req) {
  const sec = process.env.CRON_SECRET || '';
  if (!sec) return false;
  const a = String(req.headers.authorization || '');
  return a.startsWith('Bearer ') && store.safeEqual(a.slice(7), sec);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  const missing = store.missingConfig(cfg);
  if (missing.length) return res.status(503).json({ error: 'not_configured', missing });
  const q = req.query || {};
  const action = String(q.action || '');

  if (action === 'cron') {
    if (!cronOk(req)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }
    return res.status(200).json(await runCron(cfg));
  }
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }

  try {
    if (req.method === 'GET') {
      if (action === 'summary') return res.status(200).json(await summary(cfg));
      if (action === 'file') {
        if (!validMonth(q.m)) return res.status(400).json({ error: 'bad_month' });
        return await fileOut(cfg, res, q.m, String(q.id || ''), q.d || 0);
      }
      const m = validMonth(q.m) ? q.m : ymPrague(new Date());
      const mc = mailConfig();
      const period = dateValid(q.from) && dateValid(q.to);
      const [view, settings, status] = await Promise.all([period ? periodView(cfg, q.from, q.to) : monthView(cfg, m), getSettings(cfg), getJSON(cfg, K.status, {})]);
      return res.status(200).json({
        ...view, settings, keywords: KEYWORDS_SHOWN, status,
        mailbox: { configured: !!(mc.host && mc.user && mc.pass), user: mc.user ? maskUser(mc.user) : '', host: mc.host },
        cron: !!process.env.CRON_SECRET,
      });
    }
    if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ error: 'method_not_allowed' }); }

    const b = await body(req);
    const m = String(b.month || '');
    if (b.action !== 'settings' && !validMonth(m)) return res.status(400).json({ error: 'bad_month' });

    if (b.action === 'scan') {
      try {
        const budget = Math.max(8000, Math.min(40000, Number(b.budget) || 40000));
        const r = await withLock(cfg, 75, () => scanMonth(cfg, m, budget));
        if (r.busy) return res.status(409).json({ error: 'busy', message: 'Prohledávání už běží, zkuste to za chvíli.' });
        if (r.ok === false) return res.status(503).json({ error: r.error });
        await setJSON(cfg, K.status, { ...(await getJSON(cfg, K.status, {})), lastManual: new Date().toISOString() });
        return res.status(200).json(r);
      } catch (e) { return res.status(502).json({ error: 'imap', message: imapError(e) }); }
    }
    if (b.action === 'rescan') {
      // znovu projít celý měsíc; rozhodnutí u už nalezených e-mailů zůstanou
      const r = await mutate(cfg, m, (d) => { d.seen = {}; d.scanned = 0; d.done = false; d.totalAt = null; d.stats = null; if (!b.keepDownloaded) d.downloaded = [];
        if (b.full) { d.items = d.items.filter((x) => x.manual); d.dismissed = []; }   // úplně od nuly (ručně nahrané zůstanou)
      });
      return res.status(r.busy ? 409 : 200).json(r);
    }
    if (b.action === 'set') {
      const st = String(b.status || '');
      if (!['ok', 'ignored', 'check', 'link', 'other'].includes(st)) return res.status(400).json({ error: 'bad_status' });
      let learn = null;
      const r = await mutate(cfg, m, (d) => {
        const it = d.items.find((x) => x.id === b.id);
        if (!it) return { ok: false, error: 'not_found' };
        if (st === 'ok' && !it.docs.length) return { ok: false, error: 'no_file', message: 'Nejdřív nahrajte soubor dokladu.' };
        const fromMail = it.docs.some((z) => z.src === 'mail') && it.from;
        if (b.learn !== false && fromMail && !it.kw) {
          if (st === 'ok' && ['check', 'other'].includes(it.status)) learn = { list: 'trusted', key: senderKey(it.from) };
          if (st === 'ignored' && it.status === 'check') learn = { list: 'notDoc', key: senderKey(it.from) };
        }
        it.status = st; it.user = true; it.reason = st === 'ignored' ? 'Vyřazeno ručně (není doklad)' : st === 'ok' ? 'Potvrzeno ručně' : it.reason;
        return { ok: true };
      });
      if (learn && learn.key && !r.busy && r.ok !== false) {
        const sset = await getSettings(cfg);
        const other = learn.list === 'trusted' ? 'notDoc' : 'trusted';
        sset[other] = sset[other].filter((x) => x !== learn.key);
        if (!sset[learn.list].includes(learn.key)) sset[learn.list].push(learn.key);
        await setJSON(cfg, K.settings, { ...sset, updatedAt: new Date().toISOString() });
        r.learned = learn;
      }
      return res.status(r.busy ? 409 : 200).json(r);
    }
    if (b.action === 'ignoreSender') {
      const key = String(b.key || '').toLowerCase().trim();
      if (!key) return res.status(400).json({ error: 'bad_key' });
      const s = await getSettings(cfg);
      if (!s.ignoreSenders.includes(key)) s.ignoreSenders.push(key);
      await setJSON(cfg, K.settings, { ...s, updatedAt: new Date().toISOString() });
      const r = await mutate(cfg, m, (d) => {
        d.items.forEach((x) => { if ((x.key === key || isIgnored({ ignoreSenders: [key] }, x.from)) && !x.user && x.status !== 'ok') { x.status = 'ignored'; x.reason = 'Odesílatel je ve výjimkách'; } });
      });
      return res.status(r.busy ? 409 : 200).json(r);
    }
    if (b.action === 'watchSender') {
      const key = String(b.key || '').toLowerCase().trim();
      if (!key) return res.status(400).json({ error: 'bad_key' });
      const sset = await getSettings(cfg);
      if (!sset.watch.includes(key)) sset.watch.push(key);
      sset.ignoreSenders = sset.ignoreSenders.filter((x) => x !== key);
      await setJSON(cfg, K.settings, { ...sset, updatedAt: new Date().toISOString() });
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'downloaded') {
      // stažené doklady smazat ze serveru, ponechat jen značku (aby se znovu nenabízely)
      const ids = new Set((Array.isArray(b.ids) ? b.ids : []).map(String));
      const r = await mutate(cfg, m, async (d) => {
        d.downloaded = d.downloaded || [];
        const keep = [];
        for (const x of d.items) {
          if (!ids.has(x.id)) { keep.push(x); continue; }
          for (const z of x.docs || []) if (z.src === 'store' && z.fid) for (let c = 0; c < (z.chunks || 1); c++) await store.redis(cfg, ['DEL', K.file(z.fid, c)]);
          d.downloaded.push({ id: x.id, key: x.key || '', from: x.from || '', name: x.fromName || x.from || '', n: (x.docs || []).length || 1, at: new Date().toISOString() });
        }
        d.downloaded = d.downloaded.slice(-3000);
        const n = d.items.length - keep.length;
        d.items = keep;
        return { ok: true, removed: n };
      });
      return res.status(r.busy ? 409 : 200).json(r);
    }
    if (b.action === 'clearOpen') {
      const r = await mutate(cfg, m, (d) => {
        let n = 0;
        d.items.forEach((x) => { if (OPEN.includes(x.status)) { x.status = 'ignored'; x.user = true; x.reason = 'Vymazáno ze seznamu k vyřízení'; n++; } });
        if (b.missing) d.dismissed = Array.from(new Set([...(d.dismissed || []), ...(Array.isArray(b.missing) ? b.missing.map(String) : [])]));
        return { ok: true, cleared: n };
      });
      return res.status(r.busy ? 409 : 200).json(r);
    }
    if (b.action === 'dismissMissing') {
      const r = await mutate(cfg, m, (d) => { d.dismissed = Array.from(new Set([...(d.dismissed || []), String(b.key || '')])); });
      return res.status(r.busy ? 409 : 200).json(r);
    }
    if (b.action === 'move') {
      const to = String(b.to || '');
      if (!validMonth(to) || to === m) return res.status(400).json({ error: 'bad_month' });
      let moved = null;
      const r1 = await mutate(cfg, m, (d) => { const i = d.items.findIndex((x) => x.id === b.id); if (i >= 0) { moved = d.items.splice(i, 1)[0]; } });
      if (r1.busy) return res.status(409).json(r1);
      if (!moved) return res.status(404).json({ error: 'not_found' });
      moved.movedFrom = m; moved.user = true;
      const r2 = await mutate(cfg, to, (d) => { if (!d.items.some((x) => x.id === moved.id)) d.items.push(moved); d.items.sort((a, c) => a.date.localeCompare(c.date)); });
      return res.status(r2.busy ? 409 : 200).json(r2);
    }
    if (b.action === 'upload') {
      const buf = Buffer.from(String(b.data || ''), 'base64');
      if (!buf.length) return res.status(400).json({ error: 'empty' });
      if (buf.length > MAX_UPLOAD) return res.status(413).json({ error: 'too_big', message: 'Soubor je větší než 3 MB.' });
      const name = String(b.name || 'doklad.pdf').slice(0, 160);
      const f = await putFile(cfg, buf);
      const doc = { src: 'store', fid: f.fid, chunks: f.chunks, name, type: String(b.type || 'application/octet-stream').slice(0, 100), size: buf.length, manual: true };
      let upParty = '';
      try { upParty = judgeFile(buf, name, []).party || judgeFile(buf, name, []).anyParty || ''; } catch { /* ignore */ }
      const r = await mutate(cfg, m, (d) => {
        const it = b.id && d.items.find((x) => x.id === b.id);
        if (it) { it.docs.push(doc); it.status = 'ok'; it.user = true; it.reason = 'Nahráno ručně'; if (upParty) it.party = upParty; return { ok: true, id: it.id }; }
        const key = String(b.key || '');
        const id = crypto.randomBytes(8).toString('hex');
        const [yy, mm] = m.split('-').map(Number);
        const date = ymPrague(new Date()) === m ? new Date().toISOString() : new Date(Date.UTC(yy, mm - 1, 15, 12)).toISOString();
        d.items.push({ id, msgId: '', folder: '', uid: 0, uv: '', date, from: key, fromName: String(b.fromName || key || 'Ručně nahráno'), key, subject: name, kw: '', where: '', docs: [doc], links: [], status: 'ok', reason: 'Nahráno ručně', user: true, manual: true, party: upParty });
        d.items.sort((a, c) => a.date.localeCompare(c.date));
        return { ok: true, id };
      });
      return res.status(r.busy ? 409 : 200).json(r);
    }
    if (b.action === 'settings') {
      const clean = (a) => Array.from(new Set((Array.isArray(a) ? a : []).map((s) => String(s).trim()).filter(Boolean))).slice(0, 200);
      const cur = await getSettings(cfg);
      const s = { extraKeywords: clean(b.extraKeywords), ignoreSenders: clean(b.ignoreSenders).map((x) => x.toLowerCase()),
        trusted: b.trusted ? clean(b.trusted).map((x) => x.toLowerCase()) : cur.trusted, watch: b.watch ? clean(b.watch).map((x) => x.toLowerCase()) : cur.watch, notDoc: b.notDoc ? clean(b.notDoc).map((x) => x.toLowerCase()) : cur.notDoc,
        updatedAt: new Date().toISOString() };
      await setJSON(cfg, K.settings, s);
      return res.status(200).json({ ok: true, settings: s });
    }
    return res.status(400).json({ error: 'unknown_action' });
  } catch (e) {
    return res.status(500).json({ error: 'server_error', message: String(e.message || e).slice(0, 300) });
  }
};

// pro testy
module.exports._t = { kwMatch, STRONG, BODY, extractLinks, pickFolders, isDoc, walk, norm };
