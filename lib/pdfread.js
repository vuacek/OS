// Čtení textu z PDF bez externích knihoven – „pořádná“ varianta:
//  • skutečný parser objektů PDF (slovníky, pole, odkazy, proudy, ObjStm),
//  • dešifrování zabezpečených PDF bez uživatelského hesla (RC4 40–128 bit, AES-128, AES-256 / R2–R6),
//  • filtry Flate (i s PNG prediktorem), LZW, ASCII85, ASCIIHex, RunLength,
//  • text podle písma, které je u něj skutečně nastavené (ToUnicode, Identity-H, WinAnsi, Differences),
//  • text ve vložených blocích stránky (Form XObject), dědění zdrojů ze stromu stránek.
const zlib = require('zlib');
const crypto = require('crypto');

/* ---------------- lexer / parser objektů ---------------- */
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);

class Lexer {
  constructor(s, i = 0) { this.s = s; this.i = i; }
  ws() {
    const s = this.s;
    for (;;) {
      while (this.i < s.length && WS.has(s.charCodeAt(this.i))) this.i++;
      if (s[this.i] === '%') { while (this.i < s.length && s[this.i] !== '\n' && s[this.i] !== '\r') this.i++; continue; }
      return;
    }
  }
  value(depth = 0) {
    this.ws();
    const s = this.s;
    const c = s[this.i];
    if (c === undefined || depth > 60) return undefined;
    if (c === '<' && s[this.i + 1] === '<') {
      this.i += 2;
      const d = {};
      for (let k = 0; k < 4000; k++) {
        this.ws();
        if (s[this.i] === '>' && s[this.i + 1] === '>') { this.i += 2; break; }
        if (s[this.i] !== '/') { if (this.i >= s.length) break; this.i++; continue; }
        const key = this.name();
        d[key] = this.value(depth + 1);
      }
      return { dict: d };
    }
    if (c === '<') {
      const e = s.indexOf('>', this.i);
      const h = s.slice(this.i + 1, e < 0 ? s.length : e).replace(/[^0-9A-Fa-f]/g, '');
      this.i = e < 0 ? s.length : e + 1;
      return { str: Buffer.from(h.length % 2 ? h + '0' : h, 'hex') };
    }
    if (c === '[') {
      this.i++;
      const a = [];
      for (let k = 0; k < 100000; k++) {
        this.ws();
        if (s[this.i] === ']') { this.i++; break; }
        if (this.i >= s.length) break;
        const v = this.value(depth + 1);
        if (v === undefined) { this.i++; continue; }
        a.push(v);
      }
      return { arr: a };
    }
    if (c === '(') return { str: this.literal() };
    if (c === '/') return { name: this.name() };
    const m = /^[+-]?(\d+\.?\d*|\.\d+)/.exec(s.slice(this.i, this.i + 40));
    if (m) {
      this.i += m[0].length;
      // odkaz „n g R“
      const r = /^\s+(\d+)\s+R(?![A-Za-z])/.exec(s.slice(this.i, this.i + 30));
      if (r && /^\d+$/.test(m[0])) { this.i += r[0].length; return { ref: Number(m[0]), gen: Number(r[1]) }; }
      return Number(m[0]);
    }
    const w = /^[A-Za-z_'"*]+/.exec(s.slice(this.i, this.i + 30));
    if (w) { this.i += w[0].length; return w[0] === 'true' ? true : w[0] === 'false' ? false : w[0] === 'null' ? null : { op: w[0] }; }
    this.i++;
    return undefined;
  }
  name() {
    const s = this.s;
    let j = this.i + 1;
    while (j < s.length && !WS.has(s.charCodeAt(j)) && !DELIM.has(s[j])) j++;
    const raw = s.slice(this.i + 1, j);
    this.i = j;
    return raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  }
  literal() {
    const s = this.s;
    let i = this.i + 1, depth = 1;
    const out = [];
    while (i < s.length && depth > 0) {
      const ch = s[i];
      if (ch === '\\') {
        const n = s[i + 1];
        if (/[0-7]/.test(n)) { const o = /^[0-7]{1,3}/.exec(s.slice(i + 1, i + 4))[0]; out.push(parseInt(o, 8) & 255); i += 1 + o.length; continue; }
        const map = { n: 10, r: 13, t: 9, b: 8, f: 12 };
        if (n === '\r') { i += s[i + 2] === '\n' ? 3 : 2; continue; }
        if (n === '\n') { i += 2; continue; }
        out.push(map[n] !== undefined ? map[n] : n.charCodeAt(0) & 255);
        i += 2;
        continue;
      }
      if (ch === '(') depth++;
      if (ch === ')') { depth--; if (!depth) break; }
      out.push(ch.charCodeAt(0) & 255);
      i++;
    }
    this.i = i + 1;
    return Buffer.from(out);
  }
}

/* ---------------- filtry ---------------- */
function inflate(buf) {
  try { return zlib.inflateSync(buf); } catch { /* ignore */ }
  try { return zlib.inflateSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { /* ignore */ }
  try { return zlib.inflateRawSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { return null; }
}
function png(buf, parms) {
  const pred = parms && parms.Predictor;
  if (!pred || pred < 10) return buf;
  const cols = (parms.Columns || 1) * (parms.Colors || 1) * ((parms.BitsPerComponent || 8) / 8);
  const bpp = Math.max(1, Math.round((parms.Colors || 1) * ((parms.BitsPerComponent || 8) / 8)));
  const rows = Math.floor(buf.length / (cols + 1));
  const out = Buffer.alloc(rows * cols);
  let prev = Buffer.alloc(cols);
  for (let r = 0; r < rows; r++) {
    const t = buf[r * (cols + 1)];
    const line = buf.subarray(r * (cols + 1) + 1, (r + 1) * (cols + 1));
    const cur = Buffer.alloc(cols);
    for (let i = 0; i < cols; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (t === 1) v += a; else if (t === 2) v += b; else if (t === 3) v += (a + b) >> 1;
      else if (t === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 255;
    }
    cur.copy(out, r * cols);
    prev = cur;
  }
  return out;
}
function lzw(buf, early = 1) {
  const out = [];
  let dict = [], bits = 9, pos = 0, prev = null;
  const reset = () => { dict = []; for (let i = 0; i < 256; i++) dict.push([i]); dict.push(null, null); bits = 9; };
  reset();
  const read = () => {
    let v = 0;
    for (let k = 0; k < bits; k++) {
      const byte = buf[pos >> 3];
      if (byte === undefined) return -1;
      v = (v << 1) | ((byte >> (7 - (pos & 7))) & 1);
      pos++;
    }
    return v;
  };
  for (let guard = 0; guard < 5e6; guard++) {
    const code = read();
    if (code < 0 || code === 257) break;
    if (code === 256) { reset(); prev = null; continue; }
    let entry;
    if (code < dict.length && dict[code]) entry = dict[code];
    else if (prev) entry = prev.concat([prev[0]]);
    else break;
    for (const b of entry) out.push(b);
    if (prev) dict.push(prev.concat([entry[0]]));
    prev = entry;
    if (dict.length + early >= (1 << bits) && bits < 12) bits++;
  }
  return Buffer.from(out);
}
function a85(buf) {
  const s = buf.toString('latin1').replace(/\s+/g, '').replace(/^<~/, '').replace(/~>.*$/, '');
  const out = [];
  for (let i = 0; i < s.length;) {
    if (s[i] === 'z') { out.push(0, 0, 0, 0); i++; continue; }
    const chunk = s.slice(i, i + 5);
    i += 5;
    const pad = 5 - chunk.length;
    let v = 0;
    for (const ch of (chunk + 'uuuu').slice(0, 5)) v = v * 85 + (ch.charCodeAt(0) - 33);
    const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out.push(...bytes.slice(0, 4 - pad));
  }
  return Buffer.from(out);
}
function rle(buf) {
  const out = [];
  for (let i = 0; i < buf.length;) {
    const n = buf[i++];
    if (n === 128) break;
    if (n < 128) { for (let k = 0; k <= n; k++) out.push(buf[i++]); } else { const b = buf[i++]; for (let k = 0; k < 257 - n; k++) out.push(b); }
  }
  return Buffer.from(out);
}

/* ---------------- šifrování ---------------- */
const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
function rc4(key, data) {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  for (let i = 0, j = 0; i < 256; i++) { j = (j + S[i] + key[i % key.length]) & 255; [S[i], S[j]] = [S[j], S[i]]; }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255; j = (j + S[i]) & 255; [S[i], S[j]] = [S[j], S[i]];
    out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
  }
  return out;
}
function aesDec(bits, key, data) {
  if (data.length < 32) return Buffer.alloc(0);
  const iv = data.subarray(0, 16), body = data.subarray(16, 16 + Math.floor((data.length - 16) / 16) * 16);
  try { const d = crypto.createDecipheriv(`aes-${bits}-cbc`, key, iv); return Buffer.concat([d.update(body), d.final()]); } catch { /* špatná výplň */ }
  try { const d = crypto.createDecipheriv(`aes-${bits}-cbc`, key, iv); d.setAutoPadding(false); return Buffer.concat([d.update(body), d.final()]); } catch { return Buffer.alloc(0); }
}
const md5 = (...b) => crypto.createHash('md5').update(Buffer.concat(b)).digest();
const sha = (alg, ...b) => crypto.createHash(alg).update(Buffer.concat(b)).digest();
function hash2B(pwd, salt, udata) {
  let K = sha('sha256', pwd, salt, udata);
  for (let i = 0; ; i++) {
    const K1 = Buffer.concat(new Array(64).fill(Buffer.concat([pwd, K, udata])));
    const c = crypto.createCipheriv('aes-128-cbc', K.subarray(0, 16), K.subarray(16, 32));
    c.setAutoPadding(false);
    const E = Buffer.concat([c.update(K1), c.final()]);
    let sum = 0;
    for (let k = 0; k < 16; k++) sum += E[k];
    K = sha(['sha256', 'sha384', 'sha512'][sum % 3], E);
    if (i >= 63 && E[E.length - 1] <= i - 31) break;
    if (i > 300) break;
  }
  return K.subarray(0, 32);
}

/* ---------------- dokument ---------------- */
class Pdf {
  constructor(buf) {
    this.buf = buf;
    this.s = buf.toString('latin1');
    this.objs = new Map();      // n → {pos} nebo {inStm: str}
    this.cache = new Map();
    this.index();
    this.enc = null;
    try { this.setupEncryption(); } catch { this.enc = null; }
  }
  index() {
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m;
    while ((m = re.exec(this.s)) && this.objs.size < 60000) this.objs.set(Number(m[1]), { pos: m.index + m[0].length, gen: Number(m[2]) });
  }
  /** Surový objekt: { val, stream?: Buffer } */
  raw(n) {
    if (this.cache.has(n)) return this.cache.get(n);
    const o = this.objs.get(n);
    let res = null;
    if (o && o.pos !== undefined) {
      const lx = new Lexer(this.s, o.pos);
      const val = lx.value();
      let stream = null;
      lx.ws();
      if (this.s.startsWith('stream', lx.i) && val && val.dict) {
        let st = lx.i + 6;
        if (this.s[st] === '\r') st++;
        if (this.s[st] === '\n') st++;
        let len = val.dict.Length;
        if (len && len.ref !== undefined) { this.cache.set(n, { val, stream: null }); const lv = this.get(len); len = typeof lv === 'number' ? lv : undefined; }
        let end = typeof len === 'number' && len >= 0 && st + len <= this.buf.length && /^\s*endstream/.test(this.s.slice(st + len, st + len + 20)) ? st + len : -1;
        if (end < 0) { end = this.s.indexOf('endstream', st); if (end < 0) end = this.buf.length; while (end > st && (this.s[end - 1] === '\n' || this.s[end - 1] === '\r')) end--; }
        stream = this.buf.subarray(st, end);
      }
      res = { val, stream, n, gen: o.gen };
    } else if (o && o.inStm !== undefined) {
      res = { val: new Lexer(o.inStm).value(), stream: null, n, gen: 0, fromStm: true };
    } else {
      res = this.fromObjStm(n);
    }
    this.cache.set(n, res);
    return res;
  }
  fromObjStm(n) {
    if (!this.stmIndexed) {
      this.stmIndexed = true;
      for (const [k] of Array.from(this.objs)) {
        const r = this.raw(k);
        if (!r || !r.val || !r.val.dict || !r.stream || nameOf(r.val.dict.Type) !== 'ObjStm') continue;
        const data = this.streamData(r);
        if (!data) continue;
        const N = this.get(r.val.dict.N) || 0, F = this.get(r.val.dict.First) || 0;
        const s = data.toString('latin1');
        const head = s.slice(0, F).trim().split(/\s+/).map(Number);
        for (let i = 0; i < N; i++) {
          const on = head[2 * i], off = head[2 * i + 1];
          const nx = i + 1 < N ? head[2 * i + 3] : s.length - F;
          if (!this.objs.has(on) || this.objs.get(on).pos === undefined) this.objs.set(on, { inStm: s.slice(F + off, F + nx) });
        }
      }
      if (this.objs.has(n) && this.objs.get(n).inStm !== undefined) { this.cache.delete(n); return this.raw(n); }
    }
    return null;
  }
  get(v, depth = 0) {
    while (v && v.ref !== undefined && depth++ < 20) { const r = this.raw(v.ref); v = r ? r.val : null; }
    return v;
  }
  dict(v) { const x = this.get(v); return x && x.dict ? x.dict : null; }
  setupEncryption() {
    // trailer: klasický nebo v XRef proudu
    let tr = null;
    const t = this.s.lastIndexOf('trailer');
    if (t >= 0) { const v = new Lexer(this.s, t + 7).value(); if (v && v.dict && v.dict.Encrypt) tr = v.dict; }
    if (!tr) for (const [k] of this.objs) { const r = this.raw(k); if (r && r.val && r.val.dict && nameOf(r.val.dict.Type) === 'XRef' && r.val.dict.Encrypt) { tr = r.val.dict; this.xrefObj = k; break; } }
    if (!tr) return;
    const encRef = tr.Encrypt.ref;
    const E = this.dict(tr.Encrypt);
    if (!E || nameOf(E.Filter) !== 'Standard') return;
    const V = this.get(E.V) || 0, R = this.get(E.R) || 2;
    const O = strOf(this.get(E.O)), U = strOf(this.get(E.U));
    const P = this.get(E.P) || 0;
    const id0 = tr.ID && tr.ID.arr && tr.ID.arr[0] ? strOf(this.get(tr.ID.arr[0])) : Buffer.alloc(0);
    let method = 'rc4', key;
    if (V >= 4) {
      const cf = this.dict(E.CF), stmf = nameOf(E.StmF) || 'Identity';
      if (stmf === 'Identity') { this.enc = { identity: true, encRef }; return; }
      const cfm = cf && cf[stmf] ? nameOf(this.dict(cf[stmf]).CFM) : 'V2';
      method = cfm === 'AESV3' ? 'aes256' : cfm === 'AESV2' ? 'aes128' : 'rc4';
    }
    if (R >= 5) {
      const pwd = Buffer.alloc(0);
      const ks = U.subarray(40, 48);
      const ik = R >= 6 ? hash2B(pwd, ks, Buffer.alloc(0)) : sha('sha256', pwd, ks);
      const UE = strOf(this.get(E.UE));
      const d = crypto.createDecipheriv('aes-256-cbc', ik, Buffer.alloc(16));
      d.setAutoPadding(false);
      key = Buffer.concat([d.update(UE.subarray(0, 32)), d.final()]);
      method = 'aes256';
    } else {
      const n = R === 2 ? 5 : Math.max(5, Math.floor((this.get(E.Length) || 40) / 8));
      const p = Buffer.alloc(4); p.writeInt32LE(P | 0);
      const meta = E.EncryptMetadata === false && R >= 4 ? Buffer.from('ffffffff', 'hex') : Buffer.alloc(0);
      key = md5(PAD, O.subarray(0, 32), p, id0, meta).subarray(0, n);
      if (R >= 3) for (let i = 0; i < 50; i++) key = md5(key).subarray(0, n);
    }
    this.enc = { key, method, encRef };
  }
  decrypt(r, data) {
    const e = this.enc;
    if (!e || e.identity || r.fromStm || r.n === e.encRef || r.n === this.xrefObj) return data;
    if (r.val && r.val.dict && nameOf(r.val.dict.Type) === 'XRef') return data;
    if (e.method === 'aes256') return aesDec(256, e.key, data);
    const nb = Buffer.alloc(5);
    nb.writeUIntLE(r.n, 0, 3); nb.writeUIntLE(r.gen || 0, 3, 2);
    const k = md5(e.key, nb, e.method === 'aes128' ? Buffer.from('sAlT') : Buffer.alloc(0)).subarray(0, Math.min(e.key.length + 5, 16));
    return e.method === 'aes128' ? aesDec(128, k, data) : rc4(k, data);
  }
  /** Rozbalený obsah proudu (Buffer) nebo null u obrázků / neznámých filtrů */
  streamData(r) {
    if (!r || !r.stream) return null;
    let data = this.decrypt(r, r.stream);
    const d = r.val.dict;
    const f = this.get(d.Filter);
    const filters = f ? (f.arr ? f.arr.map((x) => nameOf(this.get(x))) : [nameOf(f)]) : [];
    let parms = this.get(d.DecodeParms);
    const plist = parms && parms.arr ? parms.arr.map((x) => this.dict(x)) : filters.map(() => (parms && parms.dict) || null);
    for (let i = 0; i < filters.length; i++) {
      const fl = filters[i], pm = plist[i] ? Object.fromEntries(Object.entries(plist[i]).map(([k, v]) => [k, this.get(v)])) : null;
      if (fl === 'FlateDecode' || fl === 'Fl') { data = inflate(data); if (!data) return null; data = png(data, pm); }
      else if (fl === 'LZWDecode' || fl === 'LZW') data = png(lzw(data, pm && pm.EarlyChange === 0 ? 0 : 1), pm);
      else if (fl === 'ASCII85Decode' || fl === 'A85') data = a85(data);
      else if (fl === 'ASCIIHexDecode' || fl === 'AHx') data = Buffer.from(data.toString('latin1').replace(/>.*$/s, '').replace(/[^0-9A-Fa-f]/g, ''), 'hex');
      else if (fl === 'RunLengthDecode' || fl === 'RL') data = rle(data);
      else return null;   // DCT/JPX/CCITT… = obrázky
    }
    return data;
  }
  catalog() {
    // rychlá cesta: najít „/Type /Catalog“ v textu a objekt, ve kterém leží
    const m = /\/Type\s*\/Catalog\b/.exec(this.s);
    if (m) {
      let best = null;
      for (const [k, o] of this.objs) if (o.pos !== undefined && o.pos <= m.index && (!best || o.pos > best.pos)) best = { k, pos: o.pos };
      if (best) { const r = this.raw(best.k); if (r && r.val && r.val.dict && nameOf(r.val.dict.Type) === 'Catalog') return r.val.dict; }
    }
    for (const [k] of this.objs) { const r = this.raw(k); if (r && r.val && r.val.dict && nameOf(r.val.dict.Type) === 'Catalog') return r.val.dict; }
    this.fromObjStm(-1);
    for (const [k, o] of this.objs) if (o.inStm !== undefined) { const r = this.raw(k); if (r && r.val && r.val.dict && nameOf(r.val.dict.Type) === 'Catalog') return r.val.dict; }
    return null;
  }
  /** Stránky v pořadí: [{dict, resources}] (max. limit) */
  pages(limit = 3) {
    const out = [];
    const cat = this.catalog();
    if (!cat) return out;
    const walk = (node, inh, depth) => {
      if (!node || depth > 30 || out.length >= limit) return;
      const res = node.Resources ? this.dict(node.Resources) : inh;
      if (nameOf(node.Type) === 'Pages' || node.Kids) {
        const kids = this.get(node.Kids);
        for (const k of (kids && kids.arr) || []) { walk(this.dict(k), res, depth + 1); if (out.length >= limit) return; }
        return;
      }
      out.push({ dict: node, resources: res });
    };
    walk(this.dict(cat.Pages), null, 0);
    return out;
  }
}
const nameOf = (v) => (v && v.name) || '';
const strOf = (v) => (v && v.str) || Buffer.alloc(0);

/* ---------------- písma ---------------- */
const GLYPH = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', period: '.', slash: '/',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@', underscore: '_', endash: '–', emdash: '—', bullet: '•', Euro: '€', section: '§', degree: '°', quoteright: '’', quoteleft: '‘', quotedblleft: '“', quotedblright: '”', quotedblbase: '„', nbspace: ' ', minus: '-',
  aacute: 'á', Aacute: 'Á', ccaron: 'č', Ccaron: 'Č', dcaron: 'ď', Dcaron: 'Ď', eacute: 'é', Eacute: 'É', ecaron: 'ě', Ecaron: 'Ě', iacute: 'í', Iacute: 'Í', ncaron: 'ň', Ncaron: 'Ň', oacute: 'ó', Oacute: 'Ó',
  rcaron: 'ř', Rcaron: 'Ř', scaron: 'š', Scaron: 'Š', tcaron: 'ť', Tcaron: 'Ť', uacute: 'ú', Uacute: 'Ú', uring: 'ů', Uring: 'Ů', yacute: 'ý', Yacute: 'Ý', zcaron: 'ž', Zcaron: 'Ž',
  adieresis: 'ä', odieresis: 'ö', udieresis: 'ü', Adieresis: 'Ä', Odieresis: 'Ö', Udieresis: 'Ü', germandbls: 'ß', lslash: 'ł', Lslash: 'Ł', lcaron: 'ľ', Lcaron: 'Ľ', fi: 'fi', fl: 'fl',
};
const glyphChar = (g) => {
  if (GLYPH[g] !== undefined) return GLYPH[g];
  if (/^[A-Za-z]$/.test(g)) return g;
  let m = /^uni([0-9A-Fa-f]{4})/.exec(g); if (m) return String.fromCharCode(parseInt(m[1], 16));
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(g); if (m) return String.fromCodePoint(parseInt(m[1], 16));
  m = /^([A-Za-z])\.\w+$/.exec(g); if (m) return m[1];
  return '';
};
const WIN = new TextDecoder('windows-1252');
function parseCMap(txt) {
  const map = new Map();
  const hex = (h) => parseInt(h, 16);
  const uni = (h) => { const b = Buffer.from(h.length % 4 ? h.padStart(Math.ceil(h.length / 4) * 4, '0') : h, 'hex'); let r = ''; for (let k = 0; k + 1 < b.length; k += 2) r += String.fromCharCode(b.readUInt16BE(k)); return r; };
  let bytes = 2;
  const cs = /<([0-9A-Fa-f]+)>\s*<[0-9A-Fa-f]+>\s*endcodespacerange/.exec(txt) || /begincodespacerange\s*<([0-9A-Fa-f]+)>/.exec(txt);
  if (cs) bytes = Math.max(1, cs[1].length / 2);
  txt.replace(/beginbfchar([\s\S]*?)endbfchar/g, (_, b) => { b.replace(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g, (__, c, u) => { map.set(hex(c), uni(u)); return ''; }); return ''; });
  txt.replace(/beginbfrange([\s\S]*?)endbfrange/g, (_, b) => {
    b.replace(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g, (__, lo, hi, u, arr) => {
      const L = hex(lo), H = Math.min(hex(hi), L + 5000);
      if (u !== undefined) { const base = uni(u); const last = base.charCodeAt(base.length - 1); for (let c = L; c <= H; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + (c - L))); }
      else { (arr.match(/<([0-9A-Fa-f]*)>/g) || []).forEach((x, k) => map.set(L + k, uni(x.slice(1, -1)))); }
      return '';
    });
    return '';
  });
  return { map, bytes };
}
function fontDecoder(pdf, fd) {
  if (!fd) return { two: false, dec: (b) => WIN.decode(b), width: (b) => ({ w: 500 * b.length, n: b.length }) };
  const sub = nameOf(pdf.get(fd.Subtype));
  const two = sub === 'Type0';
  let cmap = null;
  if (fd.ToUnicode) { const r = pdf.raw(fd.ToUnicode.ref); const d = r ? pdf.streamData(r) : null; if (d) cmap = parseCMap(d.toString('latin1')); }
  let diff = null, base = 'WinAnsiEncoding';
  const enc = pdf.get(fd.Encoding);
  if (enc && enc.name) base = enc.name;
  else if (enc && enc.dict) {
    base = nameOf(pdf.get(enc.dict.BaseEncoding)) || base;
    const dv = pdf.get(enc.dict.Differences);
    if (dv && dv.arr) { diff = new Map(); let code = 0; for (const x of dv.arr) { const v = pdf.get(x); if (typeof v === 'number') code = v; else if (v && v.name) diff.set(code++, glyphChar(v.name)); } }
  }
  const step = two ? 2 : (cmap && cmap.bytes === 2 && sub !== 'Type1' && sub !== 'TrueType' ? 2 : 1);
  // šířky znaků (kvůli správným mezerám mezi slovy)
  let widthOf = () => 500;
  try {
    if (two) {
      const desc = pdf.get(fd.DescendantFonts);
      const df = desc && desc.arr ? pdf.dict(desc.arr[0]) : null;
      const DW = df ? (pdf.get(df.DW) || 1000) : 1000;
      const W = df ? pdf.get(df.W) : null;
      const wm = new Map();
      if (W && W.arr) {
        const a = W.arr.map((x) => pdf.get(x));
        for (let i = 0; i < a.length;) {
          const c0 = a[i];
          if (a[i + 1] && a[i + 1].arr) { a[i + 1].arr.forEach((w, k) => wm.set(c0 + k, pdf.get(w))); i += 2; }
          else { for (let c = c0; c <= a[i + 1] && c - c0 < 70000; c++) wm.set(c, a[i + 2]); i += 3; }
        }
      }
      widthOf = (c) => (wm.has(c) ? wm.get(c) : DW);
    } else {
      const fc = pdf.get(fd.FirstChar) || 0, W = pdf.get(fd.Widths);
      const arr = W && W.arr ? W.arr.map((x) => pdf.get(x)) : null;
      if (arr) widthOf = (c) => (arr[c - fc] !== undefined ? arr[c - fc] : 500);
    }
  } catch { /* výchozí šířka */ }
  return {
    width: (b) => { let w = 0, n = 0; for (let i = 0; i + step <= b.length; i += step) { w += widthOf(step === 2 ? b.readUInt16BE(i) : b[i]); n++; } return { w, n }; },
    two: step === 2,
    dec: (b) => {
      let out = '';
      for (let i = 0; i + step <= b.length; i += step) {
        const code = step === 2 ? b.readUInt16BE(i) : b[i];
        if (cmap && cmap.map.has(code)) out += cmap.map.get(code);
        else if (diff && diff.has(code)) out += diff.get(code);
        else if (step === 1 && base !== 'Identity-H') out += WIN.decode(Buffer.from([code]));
      }
      return out;
    },
  };
}

/* ---------------- obsah stránky ---------------- */
function contentTokens(s) {
  const lx = new Lexer(s);
  const toks = [];
  for (let guard = 0; guard < 400000; guard++) {
    lx.ws();
    if (lx.i >= s.length) break;
    // vložené obrázky BI … ID … EI přeskočit
    if (s.startsWith('BI', lx.i) && /\s/.test(s[lx.i + 2] || ' ')) {
      const e = s.indexOf('EI', s.indexOf('ID', lx.i));
      lx.i = e < 0 ? s.length : e + 2;
      continue;
    }
    const start = lx.i;
    const v = lx.value();
    if (v === undefined) { if (lx.i === start) lx.i++; continue; }
    toks.push(v);
  }
  return toks;
}
function pageText(pdf, contentBufs, resources, depth, out) {
  const fontsDict = resources ? pdf.dict(resources.Font) : null;
  const xo = resources ? pdf.dict(resources.XObject) : null;
  const fonts = new Map();
  const getFont = (name) => {
    if (!fonts.has(name)) fonts.set(name, fontDecoder(pdf, fontsDict ? pdf.dict(fontsDict[name]) : null));
    return fonts.get(name);
  };
  // stav textu (zjednodušeně): pozice, měřítko, velikost písma, mezery mezi znaky/slovy
  const T = { x: 0, y: 0, lx: 0, ly: 0, a: 1, d: 1, fs: 10, tl: 0, tc: 0, tw: 0, th: 1, endX: null, endY: null };
  let font = getFont('');
  const show = (bytes) => {
    const str = font.dec(bytes);
    const fsz = Math.abs(T.fs * T.a) || 10;
    if (T.endX !== null) {
      const dy = Math.abs(T.y - T.endY), gap = T.x - T.endX;
      if (dy > fsz * 0.6) out.smart.push('\n');
      else if (gap > fsz * 0.18 || gap < -fsz * 2) out.smart.push(' ');
    }
    out.smart.push(str);
    const { w, n } = font.width(bytes);
    T.x += ((w / 1000) * T.fs + n * T.tc + (str.split(' ').length - 1) * T.tw) * T.th * T.a;
    T.endX = T.x; T.endY = T.y;
    return str;
  };
  for (const buf of contentBufs) {
    const toks = contentTokens(buf.toString('latin1'));
    const stack = [];
    for (const t of toks) {
      if (!t || t.op === undefined) { stack.push(t); continue; }
      const op = t.op;
      const num = (i) => { const v = stack[stack.length - i]; return typeof v === 'number' ? v : 0; };
      if (op === 'Tf') { const nm = stack[stack.length - 2]; if (nm && nm.name) font = getFont(nm.name); T.fs = num(1) || T.fs; }
      else if (op === 'Tc') T.tc = num(1);
      else if (op === 'Tw') T.tw = num(1);
      else if (op === 'Tz') T.th = (num(1) || 100) / 100;
      else if (op === 'TL') T.tl = num(1);
      else if (op === 'Td' || op === 'TD') { T.lx += num(2) * T.a; T.ly += num(1) * T.d; T.x = T.lx; T.y = T.ly; if (op === 'TD') T.tl = -num(1); }
      else if (op === 'Tm') { T.a = Math.hypot(num(6), num(5)) || 1; T.d = Math.hypot(num(4), num(3)) || 1; T.lx = T.x = num(2); T.ly = T.y = num(1); }
      else if (op === 'T*') { T.ly -= T.tl * T.d; T.x = T.lx; T.y = T.ly; }
      else if (op === 'BT') { T.a = 1; T.d = 1; T.x = T.y = T.lx = T.ly = 0; }
      if (op === 'Tj' || op === "'" || op === '"') {
        if (op !== 'Tj') { T.ly -= T.tl * T.d; T.x = T.lx; T.y = T.ly; }
        const st = stack[stack.length - 1];
        if (st && st.str) { const x = show(st.str); out.glued.push(x); out.spaced.push(op === 'Tj' ? x : ' ' + x); }
      } else if (op === 'TJ') {
        const a = stack[stack.length - 1];
        if (a && a.arr) for (const el of a.arr) {
          if (el && el.str) { const x = show(el.str); out.glued.push(x); out.spaced.push(x); }
          else if (typeof el === 'number') { T.x -= (el / 1000) * T.fs * T.th * T.a; if (el < -180) out.spaced.push(' '); }
        }
      } else if (op === 'Td' || op === 'TD' || op === 'T*' || op === 'Tm' || op === 'ET' || op === 'BT') out.spaced.push(' ');
      else if (op === 'Do' && depth < 4 && xo) {
        const nm = stack[stack.length - 1];
        const ref = nm && nm.name ? xo[nm.name] : null;
        const r = ref && ref.ref !== undefined ? pdf.raw(ref.ref) : null;
        if (r && r.val && r.val.dict && nameOf(pdf.get(r.val.dict.Subtype)) === 'Form') {
          const data = pdf.streamData(r);
          if (data) { out.smart.push('\n'); pageText(pdf, [data], r.val.dict.Resources ? pdf.dict(r.val.dict.Resources) : resources, depth + 1, out); out.smart.push('\n'); }
        }
      }
      stack.length = 0;
    }
    out.spaced.push(' ');
  }
}

/** Text první stránky (případně všech, opts.firstPage=false). Vrací { text, encrypted, pages, ok } */
function readPdf(buf, opts) {
  const pdf = new Pdf(buf);
  const first = !opts || opts.firstPage !== false;
  const pages = pdf.pages(first ? 1 : 30);
  const out = { glued: [], spaced: [], smart: [] };
  for (const p of pages) {
    const c = pdf.get(p.dict.Contents);
    const list = c && c.arr ? c.arr : p.dict.Contents ? [p.dict.Contents] : [];
    const bufs = list.map((x) => (x && x.ref !== undefined ? pdf.streamData(pdf.raw(x.ref)) : null)).filter(Boolean);
    try { pageText(pdf, bufs, p.resources, 0, out); } catch { /* další stránka */ }
    out.smart.push('\n\f\n');
  }
  const smart = out.smart.join('').replace(/\u0000/g, '').replace(/[ \t]+/g, ' ');
  const text = `${out.spaced.join('')} \n ${out.glued.join('')}`.replace(/\u0000/g, '');
  return { text: `${smart}\n${text}`, smart, encrypted: !!pdf.enc && !pdf.enc.identity, pages: pages.length, ok: pages.length > 0 };
}

module.exports = { readPdf };
