// Dohledání firmy v ARES (veřejný registr ekonomických subjektů, zdarma, bez registrace).
const BASE = 'https://ares.gov.cz/ekonomicke-subjekty-v-be/rest';

async function getJson(url) {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
  if (r.status === 404) return { notFound: true };
  if (!r.ok) throw new Error(`ARES HTTP ${r.status}`);
  return r.json();
}

const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

/** Najde jména aktuálních členů statutárního orgánu (jednatelé, představenstvo). */
function statutoryNames(vr) {
  const zaznamy = (vr && vr.zaznamy) || [];
  const rec = zaznamy.find((z) => z.primarniZaznam) || zaznamy[0];
  if (!rec) return [];
  const names = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (o.datumVymazu) return; // vymazaný (bývalý) člen
    const fo = o.fyzickaOsoba;
    if (fo && (fo.jmeno || fo.prijmeni)) {
      names.push(titleCase(`${fo.jmeno || ''} ${fo.prijmeni || ''}`.trim()));
      return;
    }
    Object.values(o).forEach(walk);
  };
  walk(rec.statutarniOrgany || []);
  return [...new Set(names)].slice(0, 4);
}

async function aresLookup(ico) {
  const out = { ico };
  if (!/^\d{8}$/.test(String(ico || ''))) return out;
  try {
    const j = await getJson(`${BASE}/ekonomicke-subjekty/${ico}`);
    if (j.notFound) { out.notFound = true; return out; }
    out.nazev = j.obchodniJmeno || '';
    out.sidlo = (j.sidlo && j.sidlo.textovaAdresa) || '';
  } catch (e) { out.error = String(e.message || e); return out; }
  try {
    const vr = await getJson(`${BASE}/ekonomicke-subjekty-vr/${ico}`);
    if (!vr.notFound) out.jednatele = statutoryNames(vr);
  } catch (_) { /* jednatele nejsou povinní */ }
  return out;
}

module.exports = { aresLookup, statutoryNames };
