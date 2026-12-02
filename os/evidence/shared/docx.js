/*
 * Vyplnění Word šablony (.docx) přímo v prohlížeči – bez knihoven.
 * .docx je ZIP: rozbalí se, v textu se nahradí {{pole}}, znovu se zabalí.
 * docxToHtml() z vyplněného souboru udělá stránku pro tisk / PDF.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Docx = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BLANK = '______________________________';
  const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  /* ---------- ZIP ---------- */
  async function streamBytes(u8, transform) {
    const s = new Blob([u8]).stream().pipeThrough(transform);
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  const inflateRaw = (u8) => streamBytes(u8, new DecompressionStream('deflate-raw'));
  const deflateRaw = (u8) => streamBytes(u8, new CompressionStream('deflate-raw'));

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /** Vrátí [{name, data: Uint8Array}] ve stejném pořadí jako v archivu. */
  async function readZip(buffer) {
    const u8 = new Uint8Array(buffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Soubor není platný .docx (ZIP).');
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const out = [];
    for (let k = 0; k < count; k++) {
      if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('Poškozený .docx soubor.');
      const method = dv.getUint16(off + 10, true);
      const csize = dv.getUint32(off + 20, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commLen = dv.getUint16(off + 32, true);
      const lho = dv.getUint32(off + 42, true);
      const name = dec.decode(u8.subarray(off + 46, off + 46 + nameLen));
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      const comp = u8.subarray(start, start + csize);
      let data;
      if (method === 0) data = comp;
      else if (method === 8) data = await inflateRaw(comp);
      else throw new Error('Nepodporovaná komprese v .docx.');
      out.push({ name, data });
      off += 46 + nameLen + extraLen + commLen;
    }
    return out;
  }

  async function writeZip(files) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const crc = crc32(f.data);
      const comp = await deflateRaw(f.data);
      const lh = new Uint8Array(30 + name.length);
      const l = new DataView(lh.buffer);
      l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(8, 8, true);
      l.setUint16(10, 0, true); l.setUint16(12, 0x21, true); l.setUint32(14, crc, true);
      l.setUint32(18, comp.length, true); l.setUint32(22, f.data.length, true); l.setUint16(26, name.length, true);
      lh.set(name, 30);
      const ch = new Uint8Array(46 + name.length);
      const c = new DataView(ch.buffer);
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(10, 8, true); c.setUint16(12, 0, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true);
      c.setUint32(20, comp.length, true); c.setUint32(24, f.data.length, true); c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      ch.set(name, 46);
      parts.push(lh, comp);
      central.push(ch);
      offset += lh.length + comp.length;
    }
    const cdSize = central.reduce((a, b) => a + b.length, 0);
    const end = new Uint8Array(22);
    const e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: MIME });
  }

  /* ---------- Vyplnění ---------- */
  const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  /** Word často rozdělí {{pole}} do více kousků textu – spojí je zpět. */
  function mergeSplitPlaceholders(xml) {
    return xml.replace(/\{(?:<[^>]+>)*\{((?:<[^>]+>|[^<{}]){1,400}?)\}(?:<[^>]+>)*\}/g, (m, inner) => {
      const clean = inner.replace(/<[^>]+>/g, '');
      return /^\s*\w+\??\s*$/.test(clean) ? `{{${clean.trim()}}}` : m;
    });
  }

  function fillXml(xml, vals) {
    return mergeSplitPlaceholders(xml).replace(/\{\{\s*(\w+)\??\s*\}\}/g, (m, k) => {
      const v = vals[k];
      return v === undefined || v === null || String(v).trim() === '' ? BLANK : escXml(v);
    });
  }

  const isTextPart = (n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n);

  /** Vrátí { blob, files } – vyplněný .docx a rozbalené soubory (pro náhled). */
  async function fillDocx(buffer, vals) {
    const files = await readZip(buffer);
    const dec = new TextDecoder(), enc = new TextEncoder();
    const filled = files.map((f) => (isTextPart(f.name) ? { name: f.name, data: enc.encode(fillXml(dec.decode(f.data), vals)) } : f));
    return { blob: await writeZip(filled), files: filled };
  }

  /** Seznam polí {{…}} v šabloně. */
  async function listPlaceholders(buffer) {
    const files = await readZip(buffer);
    const dec = new TextDecoder();
    const found = new Set();
    files.filter((f) => isTextPart(f.name)).forEach((f) => {
      for (const m of mergeSplitPlaceholders(dec.decode(f.data)).matchAll(/\{\{\s*(\w+)\??\s*\}\}/g)) found.add(m[1]);
    });
    return [...found];
  }

  /* ---------- Náhled pro tisk (jen v prohlížeči) ---------- */
  function docxToHtml(files) {
    const dec = new TextDecoder();
    const get = (n) => { const f = files.find((x) => x.name === n); return f ? dec.decode(f.data) : null; };
    const parse = (s) => new DOMParser().parseFromString(s, 'application/xml');
    const kids = (el, tag) => (el ? [...el.children].filter((c) => c.tagName === tag) : []);
    const kid = (el, tag) => kids(el, tag)[0] || null;
    const val = (el) => (el ? el.getAttribute('w:val') : null);
    const on = (el) => !!el && !['0', 'false', 'off'].includes(String(val(el)));
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const twip = (v) => (v ? `${(Number(v) / 20).toFixed(1)}pt` : null);

    // barvy a velikosti stylů
    const styles = {};
    const sx = get('word/styles.xml');
    if (sx) {
      for (const s of parse(sx).getElementsByTagName('w:style')) {
        const rPr = kid(s, 'w:rPr');
        styles[s.getAttribute('w:styleId')] = {
          color: val(kid(rPr, 'w:color')),
          size: val(kid(rPr, 'w:sz')),
          bold: on(kid(rPr, 'w:b')),
        };
      }
    }

    function runHtml(r, st, ctx) {
      const rPr = kid(r, 'w:rPr');
      let html = '';
      for (const c of r.children) {
        if (c.tagName === 'w:t') html += esc(c.textContent);
        else if (c.tagName === 'w:tab') html += '&emsp;';
        else if (c.tagName === 'w:br') { if (c.getAttribute('w:type') === 'page') ctx.breakAfter = true; else html += '<br>'; }
        else if (c.tagName === 'w:drawing' && ctx.images) html += ctx.images(c);
      }
      if (!html) return '';
      const css = [];
      const bEl = kid(rPr, 'w:b');
      if (bEl ? on(bEl) : st.bold) css.push('font-weight:700');
      if (on(kid(rPr, 'w:i'))) css.push('font-style:italic');
      const u = val(kid(rPr, 'w:u')); // <w:u> bez w:val = bez podtržení
      if (u && u !== 'none') css.push('text-decoration:underline');
      const sz = val(kid(rPr, 'w:sz')) || st.size;
      if (sz) css.push(`font-size:${Number(sz) / 2}pt`);
      let color = val(kid(rPr, 'w:color'));
      if (!color || color === 'auto') color = st.color;
      if (color && color !== 'auto' && color !== '000000') css.push(`color:#${color}`);
      return css.length ? `<span style="${css.join(';')}">${html}</span>` : html;
    }

    function paragraphHtml(p, ctx) {
      const pPr = kid(p, 'w:pPr');
      const st = styles[val(kid(pPr, 'w:pStyle'))] || {};
      const sp = kid(pPr, 'w:spacing');
      const css = [];
      const mb = twip(sp && sp.getAttribute('w:before')), ma = twip(sp && sp.getAttribute('w:after'));
      css.push(`margin:${mb || '0'} 0 ${ma || '0'}`);
      const jc = val(kid(pPr, 'w:jc'));
      if (jc === 'center') css.push('text-align:center');
      else if (jc === 'right') css.push('text-align:right');
      else if (jc === 'both') css.push('text-align:justify');
      const pctx = { breakAfter: false, images: ctx.images };
      let inner = '';
      for (const c of p.children) {
        if (c.tagName === 'w:r') inner += runHtml(c, st, pctx);
        else if (c.tagName === 'w:hyperlink' || c.tagName === 'w:smartTag' || c.tagName === 'w:ins') kids(c, 'w:r').forEach((r) => { inner += runHtml(r, st, pctx); });
      }
      const list = !!kid(pPr, 'w:numPr');
      const before = on(kid(pPr, 'w:pageBreakBefore')) ? '<div class="pb"></div>' : '';
      const cls = list ? ' class="li"' : '';
      return `${before}<p${cls} style="${css.join(';')}">${inner || '&nbsp;'}</p>${pctx.breakAfter ? '<div class="pb"></div>' : ''}`;
    }

    // obrázky (logo v záhlaví)
    function imagesFor(relsName) {
      const rels = get(relsName);
      const map = {};
      if (rels) for (const r of parse(rels).getElementsByTagName('Relationship')) map[r.getAttribute('Id')] = r.getAttribute('Target');
      return (drawing) => {
        const blip = drawing.getElementsByTagName('a:blip')[0];
        const ext = drawing.getElementsByTagName('wp:extent')[0];
        const target = blip && map[blip.getAttribute('r:embed')];
        if (!target) return '';
        const f = files.find((x) => x.name === 'word/' + target.replace(/^\.?\//, ''));
        if (!f) return '';
        let bin = '';
        for (let i = 0; i < f.data.length; i += 0x8000) bin += String.fromCharCode.apply(null, f.data.subarray(i, i + 0x8000));
        const type = /\.jpe?g$/i.test(target) ? 'jpeg' : 'png';
        const w = ext ? (Number(ext.getAttribute('cx')) / 360000).toFixed(2) + 'cm' : 'auto';
        return `<img src="data:image/${type};base64,${btoa(bin)}" style="width:${w}">`;
      };
    }

    let header = '';
    const docRels = get('word/_rels/document.xml.rels');
    if (docRels) {
      const rel = [...parse(docRels).getElementsByTagName('Relationship')].find((r) => /header/.test(r.getAttribute('Type')));
      if (rel) {
        const hName = 'word/' + rel.getAttribute('Target');
        const hx = get(hName);
        if (hx) {
          const ctx = { images: imagesFor(hName.replace('word/', 'word/_rels/') + '.rels') };
          header = [...parse(hx).getElementsByTagName('w:p')].map((p) => paragraphHtml(p, ctx)).join('');
        }
      }
    }

    const doc = parse(get('word/document.xml'));
    const body = doc.getElementsByTagName('w:body')[0];
    const ctx = { images: imagesFor('word/_rels/document.xml.rels') };
    let html = '';
    for (const el of body.children) {
      if (el.tagName === 'w:p') html += paragraphHtml(el, ctx);
      else if (el.tagName === 'w:tbl') {
        html += '<table class="tbl">' + kids(el, 'w:tr').map((tr) => '<tr>' + kids(tr, 'w:tc').map((tc) =>
          '<td>' + kids(tc, 'w:p').map((p) => paragraphHtml(p, ctx)).join('') + '</td>').join('') + '</tr>').join('') + '</table>';
      }
    }
    return { header, body: html };
  }

  return { readZip, writeZip, fillDocx, fillXml, listPlaceholders, docxToHtml, mergeSplitPlaceholders, BLANK, MIME };
});
