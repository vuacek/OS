// Rozpoznání údajů z textu faktury (import PDF ve Fakturaci): kdo vydal, číslo, data, částka, odběratel.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
const flat = (s) => norm(s).replace(/[^a-z0-9]+/g, '');

// vestavěné identifikátory (doplňují údaje dodavatelů z aplikace)
const BUILTIN = {
  'lyvus-marketing': { ico: '01977750', names: ['lyvus marketing'] },
  'lyvus-properties': { ico: '19172699', names: ['lyvus properties'] },
  'manh-duc-nguyen': { ico: '17124280', names: ['manh duc nguyen', 'nguyen manh duc'] },
};
const DOD = /dodavatel|supplier|prodavajici|vystavil|vystavitel|lieferant|verkaufer|poskytovatel|pronajimatel|seller|zhotovitel|rechnungssteller/g;
const ODB = /odberatel|customer|kupujici|billto|abnehmer|najemce|prijemce|buyer|objednatel|rechnungsempfanger|kunde|klient/g;

function positions(re, s) { const out = []; let m; re.lastIndex = 0; while ((m = re.exec(s)) && out.length < 50) out.push(m.index); return out; }

/** Kdo fakturu vydal: suppliers = [{id, name, ico, dic}] */
function detectSupplier(text, suppliers) {
  const f = flat(text);
  const dod = positions(DOD, f), odb = positions(ODB, f);
  const cands = [];
  for (const s of suppliers) {
    const b = BUILTIN[s.id] || {};
    const keys = [];
    const ico = String(s.ico || b.ico || '').replace(/\D/g, '');
    if (ico.length >= 6) keys.push(ico);
    const dic = flat(s.dic || '');
    if (dic.length >= 8) keys.push(dic);
    const nm = flat(String(s.name || '').replace(/,?\s*(s\.\s?r\.\s?o\.|spol\.\s*s\s*r\.\s*o\.|a\.\s?s\.)\s*$/i, ''));
    if (nm.length >= 6) keys.push(nm);
    (b.names || []).forEach((x) => keys.push(flat(x)));
    let pos = -1;
    for (const k of keys) { const p = f.indexOf(k); if (p >= 0 && (pos < 0 || p < pos)) pos = p; }
    if (pos >= 0) cands.push({ id: s.id, pos });
  }
  if (!cands.length) return { id: '', how: 'nenalezen' };
  // sekce dokladu: komu patří pozice (nejbližší předchozí štítek Dodavatel / Odběratel)
  const sectionOf = (p) => {
    const d = Math.max(-1, ...dod.filter((x) => x <= p)), o = Math.max(-1, ...odb.filter((x) => x <= p));
    if (d < 0 && o < 0) return '';
    return d > o ? 'dod' : 'odb';
  };
  const inDod = cands.filter((c) => sectionOf(c.pos) === 'dod');
  if (inDod.length) return { id: inDod.sort((a, b) => a.pos - b.pos)[0].id, how: 'v části Dodavatel' };
  const notOdb = cands.filter((c) => sectionOf(c.pos) !== 'odb');
  if (notOdb.length) return { id: notOdb.sort((a, b) => a.pos - b.pos)[0].id, how: 'na faktuře' };
  return { id: cands.sort((a, b) => a.pos - b.pos)[0].id, how: 'pozor – uveden jako odběratel', asCustomer: true };
}

const DATE = /(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})|(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\/(\d{1,2})\/(\d{4})/;
function dateAfter(text, labelRe) {
  const t = String(text);
  const re = new RegExp(labelRe.source, 'gi');
  let m;
  while ((m = re.exec(t))) {
    const seg = t.slice(m.index + m[0].length, m.index + m[0].length + 60);
    const d = DATE.exec(seg);
    if (d) {
      let y, mo, da;
      if (d[3]) [da, mo, y] = [d[1], d[2], d[3]]; else if (d[4]) [y, mo, da] = [d[4], d[5], d[6]]; else [da, mo, y] = [d[7], d[8], d[9]];
      if (Number(mo) >= 1 && Number(mo) <= 12 && Number(da) >= 1 && Number(da) <= 31) return `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    }
  }
  return '';
}
// částka: s haléři (12 100,00 / 1,250.00) nebo s měnou (12 100 Kč); ne procenta, data, účty
const MONEY = /(?<![\d,.\/:])(-?(?:\d{1,3}(?:[  .']\d{3})+|\d+),\d{2}(?!\d)|-?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}(?!\d)|-?\d{1,3}(?:[  .']\d{3})+(?=\s*(?:kč|czk|eur|€|,-))|-?\d+(?=\s*(?:kč|czk|eur|€|,-)))(?!\s?%)(?![\d\/])(\s*(?:kč|czk|eur|€|,-))?/gi;
function parseMoney(str) {
  let s = String(str).replace(/[  ']/g, '');
  const dec = /[,.](\d{2})$/.exec(s);
  s = dec ? s.slice(0, -3).replace(/[.,]/g, '') + '.' + dec[1] : s.replace(/[.,]/g, '');
  return Number(s);
}
function moneyIn(line) {
  const out = [];
  let m;
  MONEY.lastIndex = 0;
  while ((m = MONEY.exec(line))) {
    const v = parseMoney(m[1]);
    if (isFinite(v) && Math.abs(v) < 1e9) out.push({ value: v, cur: /eur|€/i.test(m[2] || '') ? 'EUR' : /k[čc]|czk|,-/i.test(m[2] || '') ? 'CZK' : '' });
  }
  return out;
}
// pořadí štítků: nejdřív „k úhradě“, pak „celkem s DPH“, nakonec obecné „celkem“
const TIERS = [
  /k\s*úhradě|k\s*uhrade|zbývá\s*(?:k\s*)?uhradit|zbyva\s*(?:k\s*)?uhradit|celková částka k úhradě|amount due|total due|balance due|zu zahlen|zahlbetrag/i,
  /celkem\s*(?:s|vč\.?|včetně|vcetne|vc\.?)\s*dph|celková částka|total\s*(?:incl|inc\.|amount)|gesamtbetrag|endbetrag|rechnungsbetrag|brutto/i,
  /celkem|total|summe|částka|castka/i,
];
const NOT_TOTAL = /bez\s*dph|základ|zaklad|excl|netto|zálo|zalo|sazba|dph\s*\d|\d\s*%|zaokrouhl|sleva|discount|subtotal|mezisoučet/i;
function findTotal(raw) {
  const lines = String(raw).split('\n').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const docCur = (String(raw).match(/eur|€/gi) || []).length > (String(raw).match(/kč|czk/gi) || []).length ? 'EUR' : 'CZK';
  for (let t = 0; t < TIERS.length; t++) {
    const cands = [];
    lines.forEach((line, i) => {
      const lm = TIERS[t].exec(line);
      if (!lm) return;
      if (t > 0 && NOT_TOTAL.test(line)) return;
      if (t === 0 && /zaplaceno|uhrazeno/i.test(line) && !/zbývá|zbyva/i.test(line)) return;
      let ms = moneyIn(line).filter((x) => x.value !== 0);
      if (!ms.length) {
        // částka bývá i na dalším řádku (velké „K úhradě“ v záhlaví)
        for (let k = 1; k <= 2 && i + k < lines.length && !ms.length; k++) {
          if (TIERS.some((re) => re.test(lines[i + k])) && !moneyIn(lines[i + k]).length) break;
          ms = moneyIn(lines[i + k]).filter((x) => x.value !== 0);
        }
      }
      if (ms.length) { const last = ms[ms.length - 1]; cands.push({ ...last, cur: last.cur || (/eur|€/i.test(line) ? 'EUR' : /kč|czk/i.test(line) ? 'CZK' : '') }); }
    });
    if (cands.length) {
      const best = cands.reduce((a, c) => (Math.abs(c.value) > Math.abs(a.value) ? c : a));
      return { value: best.value, cur: best.cur || docCur };
    }
  }
  // záloha: největší částka v dokumentu
  const all = lines.flatMap(moneyIn).filter((x) => x.value > 0);
  if (all.length) { const best = all.reduce((a, c) => (c.value > a.value ? c : a)); return { value: best.value, cur: best.cur || docCur }; }
  return null;
}

function partyAfter(raw, labelRe) {
  const out = { name: '', ico: '', dic: '' };
  const om = labelRe.exec(raw);
  if (!om) return out;
  const seg = raw.slice(om.index + om[0].length, om.index + om[0].length + 300);
  const lines = seg.split('\n').map((x) => x.trim()).filter(Boolean);
  const first = (lines[0] || '').split(/,\s*(?=IČ|IC\b|DIČ|DIC\b|VAT)|\s+(?:IČO?|IC|DIČ|DIC)\s*:?\s*\d|\s+(?:Odběratel|Odberatel|Customer|Issue date|Datum|Splatnost|Due date)\b/i)[0];
  out.name = first.replace(/[:,;]+$/, '').trim().slice(0, 80);
  const cut = seg.search(/odběratel|odberatel|customer|kupující|bill to|abnehmer|objednatel/i);
  const own = cut > 0 ? seg.slice(0, cut) : seg;
  const ico = /IČO?\s*:?\s*(\d{8})|\bIC\s*:?\s*(\d{8})/i.exec(own);
  if (ico) out.ico = ico[1] || ico[2];
  const dic = /DIČ\s*:?\s*([A-Z]{2}\d{8,10})|\bDIC\s*:?\s*([A-Z]{2}\d{8,10})/i.exec(own);
  if (dic) out.dic = dic[1] || dic[2];
  return out;
}

/** Údaje z textu faktury (text s řádky – nejlépe „smart“ text z pdfread) */
function parseInvoice(text, suppliers) {
  const raw = String(text || '').replace(/\r/g, '');
  const t = raw.replace(/\s+/g, ' ');
  const sup = detectSupplier(t, suppliers || []);
  let number = '';
  const n1 = /(?:číslo|cislo)\s+(?:faktury|dokladu|daňového dokladu)\s*:?\s*([A-Z0-9][A-Z0-9\-\/]{2,24})/i.exec(t)
    || /(?:faktura|daňový doklad|danovy doklad|invoice|rechnung|zálohová faktura)\s*[-–:]?\s*(?:č\.|c\.|číslo|no\.?|nr\.?|number|#)\s*:?\s*([A-Z0-9][A-Z0-9\-\/]{2,24})/i.exec(t)
    || /(?:invoice|rechnung)\s*(?:no\.?|nr\.?|number|#)?\s*:?\s*([A-Z]{0,4}[\-\/]?\d[\dA-Z\-\/]{2,24})/i.exec(t)
    || /(?:faktura|daňový doklad|danovy doklad)\s*[-–:]?\s*(\d[\dA-Z\-\/]{2,24})/i.exec(t);
  if (n1) number = n1[1].replace(/[\-\/]+$/, '');
  const vs = (/variabiln\S*\s+symbol\s*:?\s*(\d{1,10})/i.exec(t) || /\bVS\s*:?\s*(\d{1,10})\b/.exec(t) || [])[1] || '';
  if (!number && vs) number = vs;
  const issueDate = dateAfter(t, /datum vystavení|datum vystaveni|vystaveno|datum dokladu|date of issue|issue date|invoice date|rechnungsdatum|ausstellungsdatum/);
  const dueDate = dateAfter(t, /datum splatnosti|splatnost|due date|payment due|fällig|zahlbar bis/);
  const taxDate = dateAfter(t, /duzp|zdanitelného plnění|zdanitelneho plneni|datum plnění|datum plneni|leistungsdatum|tax point/);
  const total = findTotal(raw);
  // odběratel: první řádek za štítkem + IČO/DIČ v jeho části
  const customer = { name: '', ico: '', dic: '' };
  const om = /(odběratel|odberatel|customer|kupující|kupujici|bill to|abnehmer|nájemce|najemce|objednatel)[ \t]*:?[ \t]*/i.exec(raw);
  if (om) {
    const seg = raw.slice(om.index + om[0].length, om.index + om[0].length + 300);
    const lines = seg.split('\n').map((x) => x.trim()).filter(Boolean);
    const first = (lines[0] || '').split(/,\s*(?=IČ|IC\b|DIČ|DIC\b|VAT)|\s+(?:IČO?|IC|DIČ|DIC)\s*:?\s*\d|\s+(?:Issue date|Datum|Splatnost|Due date)\b/i)[0];
    customer.name = first.replace(/[:,;]+$/, '').trim().slice(0, 80);
    const ico = /IČO?\s*:?\s*(\d{8})|\bIC\s*:?\s*(\d{8})/i.exec(seg);
    if (ico) customer.ico = ico[1] || ico[2];
    const dic = /DIČ\s*:?\s*([A-Z]{2}\d{8,10})|\bDIC\s*:?\s*([A-Z]{2}\d{8,10})|VAT\s*(?:ID|No\.?)?\s*:?\s*([A-Z]{2}[0-9A-Z]{8,12})/i.exec(seg);
    if (dic) customer.dic = dic[1] || dic[2] || dic[3];
  }
  // vystavitel (pro „Ostatní faktury“): první řádek za štítkem Dodavatel + IČO/DIČ v jeho části
  const issuer = partyAfter(raw, /(dodavatel|prodávající|prodavajici|vystavil|vystavitel|supplier|seller|lieferant|verkäufer|poskytovatel|pronajímatel|pronajimatel|zhotovitel)[ \t]*:?[ \t]*/i);
  if (!issuer.ico) { // bez štítku: první IČO v dokladu, které není odběratele
    const re = /IČO?\s*:?\s*(\d{8})|\bIC\s*:?\s*(\d{8})/gi; let m;
    while ((m = re.exec(raw))) { const v = m[1] || m[2]; if (v !== customer.ico) { issuer.ico = v; break; } }
  }
  return { supplierId: sup.id, supplierHow: sup.how, asCustomer: !!sup.asCustomer, number, vs, issueDate, taxDate, dueDate,
    total: total ? total.value : 0, currency: total ? total.cur : 'CZK', customer, issuer };
}

module.exports = { parseInvoice, detectSupplier };
