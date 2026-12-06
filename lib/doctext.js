// Vytažení textu z PDF / DOCX / ISDOC bez externích knihoven (pro rozpoznání, zda je příloha doklad).
// PDF: rozbalí komprimované proudy (FlateDecode), čte textové operátory a mapy ToUnicode (fonty Identity-H).
// Nejde o dokonalé čtení – cílem je najít slova jako „faktura“, „daňový doklad“, „invoice“.
const zlib = require('zlib');
const { readPdf } = require('./pdfread');

function inflate(buf) {
  try { return zlib.inflateSync(buf); } catch { /* ignore */ }
  try { return zlib.inflateRawSync(buf); } catch { /* ignore */ }
  try { return zlib.unzipSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { return null; }
}

function pdfStreams(buf) {
  const out = [];
  const s = buf.toString('latin1');
  let i = 0;
  while (out.length < 400) {
    const a = s.indexOf('stream', i);
    if (a < 0) break;
    let start = a + 6;
    if (s[start] === '\r') start++;
    if (s[start] === '\n') start++;
    const e = s.indexOf('endstream', start);
    if (e < 0) break;
    const dictStart = s.lastIndexOf('<<', a);
    const dict = dictStart >= 0 && a - dictStart < 2000 ? s.slice(dictStart, a) : '';
    const raw = buf.subarray(start, e);
    if (/\/Filter\s*\/FlateDecode|\/Filter\s*\[\s*\/FlateDecode/.test(dict)) {
      const d = inflate(raw);
      if (d) out.push(d.toString('latin1'));
    } else if (!/\/Filter/.test(dict)) out.push(raw.toString('latin1'));
    i = e + 9;
  }
  return out;
}

function parseCMap(txt) {
  const map = new Map();
  const hex = (h) => parseInt(h, 16);
  const uni = (h) => { let r = ''; for (let k = 0; k + 4 <= h.length; k += 4) r += String.fromCharCode(hex(h.slice(k, k + 4))); return r; };
  txt.replace(/beginbfchar([\s\S]*?)endbfchar/g, (_, b) => {
    b.replace(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g, (__, c, u) => { map.set(hex(c), uni(u)); return ''; });
    return '';
  });
  txt.replace(/beginbfrange([\s\S]*?)endbfrange/g, (_, b) => {
    b.replace(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g, (__, lo, hi, ___, u, arr) => {
      const L = hex(lo), H = Math.min(hex(hi), L + 2000);
      if (u !== undefined) { const base = hex(u.slice(0, 4)); for (let c = L; c <= H; c++) map.set(c, String.fromCharCode(base + (c - L))); }
      else if (arr) { const list = arr.match(/<([0-9A-Fa-f]+)>/g) || []; list.forEach((x, k) => map.set(L + k, uni(x.slice(1, -1)))); }
      return '';
    });
    return '';
  });
  return map;
}

function literal(str) {
  return str.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, c) => {
    if (/^[0-7]+$/.test(c)) return String.fromCharCode(parseInt(c, 8));
    return { n: '\n', r: '\r', t: '\t', b: '', f: '', '(': '(', ')': ')', '\\': '\\' }[c];
  });
}
const letters = (s) => (s.match(/[A-Za-zÀ-žА-я]/g) || []).length;

function decodeHex(h, maps) {
  if (/^feff/i.test(h)) { let r = ''; for (let k = 4; k + 4 <= h.length; k += 4) r += String.fromCharCode(parseInt(h.slice(k, k + 4), 16)); return r; }
  let best = '', bestScore = -1e9;
  for (const mp of maps) {
    for (const step of h.length % 4 === 0 ? [4, 2] : [2]) {
      let r = '', miss = 0;
      for (let k = 0; k + step <= h.length; k += step) { const u = mp.get(parseInt(h.slice(k, k + step), 16)); if (u === undefined) miss++; else r += u; }
      const sc = letters(r) - 3 * miss;
      if (sc > bestScore) { bestScore = sc; best = r; }
    }
  }
  let one = '';
  for (let k = 0; k + 2 <= h.length; k += 2) one += String.fromCharCode(parseInt(h.slice(k, k + 2), 16));
  if (letters(one) > bestScore) best = one;
  return best;
}

/* ---------- objekty PDF (kvůli první stránce) ---------- */
function streamData(raw, body) {
  const a = body.indexOf('stream');
  if (a < 0) return null;
  let st = a + 6;
  if (body[st] === '\r') st++;
  if (body[st] === '\n') st++;
  const e = body.lastIndexOf('endstream');
  const bytes = Buffer.from(body.slice(st, e > st ? e : body.length), 'latin1');
  const dict = body.slice(0, a);
  if (/\/FlateDecode/.test(dict)) { const d = inflate(bytes); return d ? d.toString('latin1') : null; }
  if (/\/Filter/.test(dict)) return null;
  return bytes.toString('latin1');
}
function pdfObjects(buf) {
  const s = buf.toString('latin1');
  const objs = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  const pos = [];
  let m;
  while ((m = re.exec(s)) && pos.length < 20000) pos.push({ n: Number(m[1]), start: m.index + m[0].length });
  pos.forEach((p, i) => {
    const next = i + 1 < pos.length ? pos[i + 1].start : s.length;
    let end = s.indexOf('endobj', p.start);
    if (end < 0 || end > next) end = next;
    objs.set(p.n, s.slice(p.start, end));
  });
  // objekty uložené v komprimovaných proudech (ObjStm)
  for (const [, body] of Array.from(objs)) {
    if (!/\/Type\s*\/ObjStm/.test(body.slice(0, 400))) continue;
    const data = streamData(buf, body);
    if (!data) continue;
    const N = Number((body.match(/\/N\s+(\d+)/) || [])[1] || 0), F = Number((body.match(/\/First\s+(\d+)/) || [])[1] || 0);
    const head = data.slice(0, F).trim().split(/\s+/).map(Number);
    for (let k = 0; k < N; k++) {
      const on = head[2 * k], off = head[2 * k + 1];
      const nx = k + 1 < N ? head[2 * k + 3] : data.length - F;
      if (!objs.has(on)) objs.set(on, data.slice(F + off, F + nx));
    }
  }
  return objs;
}
const refs = (str) => Array.from(String(str).matchAll(/(\d+)\s+\d+\s+R/g)).map((x) => Number(x[1]));
/** Obsahové proudy první stránky (null, když se strukturu nepodaří přečíst) */
function firstPageStreams(buf, objs) {
  let cat = null;
  for (const [, b] of objs) if (/\/Type\s*\/Catalog/.test(b)) { cat = b; break; }
  if (!cat) return null;
  let node = objs.get(refs((cat.match(/\/Pages\s+\d+\s+\d+\s+R/) || [''])[0])[0]);
  for (let depth = 0; node && depth < 25; depth++) {
    if (/\/Type\s*\/Pages\b/.test(node)) {
      const kids = (node.match(/\/Kids\s*\[([^\]]*)\]/) || [])[1];
      node = kids ? objs.get(refs(kids)[0]) : null;
      continue;
    }
    if (/\/Type\s*\/Page\b/.test(node)) {
      let list = [];
      const arr = node.match(/\/Contents\s*\[([^\]]*)\]/);
      if (arr) list = refs(arr[1]);
      else {
        const one = node.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
        if (one) {
          const o = objs.get(Number(one[1])) || '';
          list = /^\s*\[/.test(o) ? refs(o) : [Number(one[1])];
        }
      }
      const out = list.map((n) => streamData(buf, objs.get(n) || '')).filter(Boolean);
      return out.length ? out : null;
    }
    break;
  }
  return null;
}

function pdfText(buf, opts) {
  let streams = pdfStreams(buf);
  const maps = streams.filter((t) => t.includes('beginbfchar') || t.includes('beginbfrange')).map(parseCMap).filter((m) => m.size);
  let firstPage = false;
  if (opts && opts.firstPage) {
    try { const fp = firstPageStreams(buf, pdfObjects(buf)); if (fp) { streams = fp; firstPage = true; } } catch { /* celé PDF */ }
  }
  const glued = [], spaced = [];
  const TOK = /\((?:\\.|[^\\)])*\)|<([0-9A-Fa-f\s]*)>/g;
  for (const t of streams) {
    if (!/(Tj|TJ|')/.test(t) || t.includes('begincmap')) continue;
    // textové operátory: (…) Tj, <…> Tj, [ … ] TJ, (…) '
    t.replace(/\[(?:\\.|[^\]\\])*\]\s*TJ|\((?:\\.|[^\\)])*\)\s*(?:Tj|')|<[0-9A-Fa-f\s]+>\s*Tj|\bET\b|\bT[dD*]\b|\bTm\b/g, (m) => {
      if (/^(ET|T[dD*]|Tm)$/.test(m)) { spaced.push(' '); return ''; }
      let str = '';
      m.replace(TOK, (tok, hex) => { str += hex !== undefined ? decodeHex(hex.replace(/\s+/g, ''), maps) : literal(tok.slice(1, -1)); return ''; });
      glued.push(str); spaced.push(str);
      return '';
    });
    spaced.push(' ');
  }
  const meta = buf.toString('latin1').match(/\/(Title|Subject|Keywords)\s*\(((?:\\.|[^\\)])*)\)/g) || [];
  meta.forEach((x) => { const v = literal(x.replace(/^\/\w+\s*\(/, '').replace(/\)$/, '')); glued.push(' ' + v + ' '); spaced.push(' ' + v + ' '); });
  const text = `${spaced.join('')} \n ${glued.join('')}`;
  return { text, firstPage, encrypted: /\/Encrypt\s/.test(buf.toString('latin1', 0, Math.min(buf.length, 4000000))) };
}

/** Minimální čtení ZIPu (DOCX/ISDOCX): obsah jednoho souboru podle jména */
function zipEntry(buf, want) {
  let i = 0;
  while (i < buf.length - 30) {
    if (buf.readUInt32LE(i) !== 0x04034b50) { i++; continue; }
    const method = buf.readUInt16LE(i + 8), csize = buf.readUInt32LE(i + 18);
    const nlen = buf.readUInt16LE(i + 26), xlen = buf.readUInt16LE(i + 28);
    const name = buf.toString('utf8', i + 30, i + 30 + nlen);
    const start = i + 30 + nlen + xlen;
    if (want.test(name)) {
      const data = buf.subarray(start, start + csize);
      if (method === 0) return data.toString('utf8');
      try { return zlib.inflateRawSync(data).toString('utf8'); } catch { return ''; }
    }
    i = start + Math.max(csize, 1);
  }
  return '';
}

/** Text dokumentu pro rozpoznání. readable = podařilo se přečíst rozumné množství textu. */
function docText(buf, name, opts) {
  const n = String(name || '').toLowerCase();
  const head = buf.subarray(0, 1024).toString('latin1');
  let text = '', encrypted = false, all = '';
  if (head.includes('%PDF')) {
    // dvě nezávislé čtečky – platí, co najde kterákoli z nich
    let a = { text: '' }, b = { text: '' };
    try { a = readPdf(buf, { firstPage: !opts || opts.firstPage !== false }); } catch { /* záloha níže */ }
    try { b = pdfText(buf, opts); } catch { /* ignore */ }
    text = `${a.text || ''}\n${b.text || ''}`;
    encrypted = !!(a.encrypted || b.encrypted);
    if (opts && opts.all) {
      try { all = readPdf(buf, { firstPage: false }).text; } catch { /* ignore */ }
      try { all += '\n' + pdfText(buf, {}).text; } catch { /* ignore */ }
    }
  } else if (head.startsWith('PK')) text = (zipEntry(buf, /^word\/document\.xml$/) || zipEntry(buf, /\.isdoc$|\.xml$/)).replace(/<[^>]+>/g, ' ');
  else if (/\.(xml|isdoc)$/.test(n) || /^\s*<\?xml/.test(head)) text = buf.toString('utf8');
  text = text.replace(/\s+/g, ' ').slice(0, 400000);
  return { text, all: all.replace(/\s+/g, ' ').slice(0, 800000), readable: letters(text) >= 40, encrypted };
}

module.exports = { docText, pdfText };
