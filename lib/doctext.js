// Vytažení textu z PDF / DOCX / ISDOC bez externích knihoven (pro rozpoznání, zda je příloha doklad).
// PDF: rozbalí komprimované proudy (FlateDecode), čte textové operátory a mapy ToUnicode (fonty Identity-H).
// Nejde o dokonalé čtení – cílem je najít slova jako „faktura“, „daňový doklad“, „invoice“.
const zlib = require('zlib');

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

function pdfText(buf) {
  const streams = pdfStreams(buf);
  const maps = streams.filter((t) => t.includes('beginbfchar') || t.includes('beginbfrange')).map(parseCMap).filter((m) => m.size);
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
  return { text, encrypted: /\/Encrypt\s/.test(buf.toString('latin1', 0, Math.min(buf.length, 4000000))) };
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
function docText(buf, name) {
  const n = String(name || '').toLowerCase();
  const head = buf.subarray(0, 8).toString('latin1');
  let text = '', encrypted = false;
  if (head.startsWith('%PDF')) ({ text, encrypted } = pdfText(buf));
  else if (head.startsWith('PK')) text = (zipEntry(buf, /^word\/document\.xml$/) || zipEntry(buf, /\.isdoc$|\.xml$/)).replace(/<[^>]+>/g, ' ');
  else if (/\.(xml|isdoc)$/.test(n)) text = buf.toString('utf8');
  text = text.replace(/\s+/g, ' ').slice(0, 300000);
  return { text, readable: letters(text) >= 150, encrypted };
}

module.exports = { docText, pdfText };
