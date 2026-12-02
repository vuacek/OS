// E-mailový robot: projde nové e-maily ve schránce (IMAP), rozpozná poptávky
// a pro každou vytvoří kartu klienta se stavem "Poptávka".
// E-maily ve schránce nemění (neoznačuje jako přečtené, nemaže).
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const store = require('../../lib/evidence/store');
const { aresLookup } = require('../../lib/evidence/ares');
const { analyzeEmail, buildCard } = require('../../os/evidence/shared/extract');
const mailcfg = require('../../lib/evidence/mailcfg');

const META_KEY = 'evidence-smluv:mail-robot';
const MAX_NEW_PER_RUN = 20;
const MAX_REMEMBERED = 3000;

const list = (v) => String(v || '').split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
const uid = () => (require('crypto').randomUUID());

async function imapConfig(cfg) {
  const m = await mailcfg.getMailConfig(cfg);
  return {
    host: m.imapHost,
    port: m.imapPort,
    user: m.user,
    pass: m.pass,
    folder: m.folder,
    firstDays: Number(process.env.IMAP_FIRST_DAYS || 3),
    keywords: list(process.env.INQUIRY_KEYWORDS),
    onlyTo: list(process.env.INQUIRY_TO),
    ownAddresses: [m.user, ...list(process.env.OWN_ADDRESSES)].filter(Boolean),
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  if (store.missingConfig(cfg).length) return res.status(503).json({ error: 'not_configured' });
  if (!store.passwordOk(req, cfg) && !store.cronOk(req, cfg)) {
    await store.delay(600);
    return res.status(401).json({ error: 'unauthorized' });
  }

  const im = await imapConfig(cfg);
  const missing = [['server', im.host], ['e-mail', im.user], ['heslo', im.pass]].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) return res.status(503).json({ error: 'imap_not_configured', missing });

  const meta = (await store.getJSON(cfg, META_KEY)) || { processed: [] };
  const processed = new Set(meta.processed || []);
  const since = meta.lastCheck
    ? new Date(new Date(meta.lastCheck).getTime() - 2 * 86400000)
    : new Date(Date.now() - im.firstDays * 86400000);

  const summary = { ok: true, checked: 0, created: [], skipped: [] };
  const newIds = [];
  const sources = [];

  const client = new ImapFlow({
    host: im.host, port: im.port, secure: im.port === 993,
    auth: { user: im.user, pass: im.pass }, logger: false,
  });

  try {
    await client.connect();
    const lock = await client.getMailboxLock(im.folder);
    try {
      const uids = (await client.search({ since }, { uid: true })) || [];
      if (uids.length) {
        // 1) jen obálky – zjistit, které e-maily jsou nové
        const fresh = [];
        for await (const msg of client.fetch(uids.slice(-200), { uid: true, envelope: true }, { uid: true })) {
          const id = (msg.envelope && msg.envelope.messageId) || `uid:${msg.uid}`;
          if (!processed.has(id)) fresh.push({ uid: msg.uid, id });
        }
        summary.checked = fresh.length;
        // 2) stáhnout celé jen nové e-maily (nejnovější)
        const take = fresh.slice(-MAX_NEW_PER_RUN);
        if (take.length) {
          const byUid = new Map(take.map((m) => [m.uid, m.id]));
          for await (const msg of client.fetch(take.map((m) => m.uid), { uid: true, source: true }, { uid: true })) {
            sources.push({ id: byUid.get(msg.uid), source: msg.source });
          }
        }
      }
    } finally {
      lock.release();
    }
    await client.logout().catch(() => {});
  } catch (e) {
    try { client.close(); } catch (_) { /* ignore */ }
    const msg = String((e && (e.responseText || e.message)) || e);
    return res.status(502).json({ error: 'imap_error', message: msg });
  }

  try {
    const data = await store.readData(cfg);
    const knownEmails = new Set(data.clients.map((c) => String(c.email || '').toLowerCase()).filter(Boolean));
    const newCards = [];

    for (const { id, source } of sources) {
      newIds.push(id);
      let parsed;
      try { parsed = await simpleParser(source); } catch (_) { summary.skipped.push({ id, reason: 'nečitelný e-mail' }); continue; }

      const from = (parsed.from && parsed.from.value && parsed.from.value[0]) || {};
      const replyTo = parsed.replyTo && parsed.replyTo.value && parsed.replyTo.value[0];
      const toList = [].concat(parsed.to ? parsed.to.value || [] : [], parsed.cc ? parsed.cc.value || [] : []).map((a) => a.address);
      const h = parsed.headers;
      const bulk = h.has('list-unsubscribe') || h.has('list-id') ||
        /bulk|list|junk/i.test(String(h.get('precedence') || '')) ||
        (h.has('auto-submitted') && String(h.get('auto-submitted')).toLowerCase() !== 'no');

      const analysis = analyzeEmail({
        fromAddress: from.address,
        fromName: from.name,
        replyTo: replyTo && replyTo.address && replyTo.address !== from.address ? replyTo.address : '',
        to: toList,
        subject: parsed.subject || '',
        text: parsed.text || '',
        messageId: parsed.messageId || id,
        date: parsed.date ? parsed.date.toISOString() : null,
        bulk,
      }, { ownAddresses: im.ownAddresses, keywords: im.keywords, onlyTo: im.onlyTo });

      if (!analysis.inquiry) { summary.skipped.push({ subject: parsed.subject || '', reason: analysis.reason }); continue; }
      const email = analysis.fields.email;
      if (knownEmails.has(email)) { summary.skipped.push({ subject: parsed.subject || '', reason: `odesílatel ${email} už je v evidenci` }); continue; }

      const ares = analysis.fields.ico ? await aresLookup(analysis.fields.ico) : null;
      const card = { id: uid(), ...buildCard(analysis, ares), vytvoreno: new Date().toISOString() };
      newCards.push(card);
      knownEmails.add(email);
      summary.created.push({ nazev: card.nazev, email: card.email });
    }

    if (newCards.length) {
      // znovu načíst těsně před zápisem, aby se nepřepsaly souběžné úpravy z aplikace
      const latest = await store.readData(cfg);
      await store.writeData(cfg, [...latest.clients, ...newCards]);
    }

    const remembered = [...processed, ...newIds].slice(-MAX_REMEMBERED);
    await store.setJSON(cfg, META_KEY, { lastCheck: new Date().toISOString(), processed: remembered });
    return res.status(200).json(summary);
  } catch (e) {
    return res.status(500).json({ error: 'server_error', message: String(e.message || e) });
  }
};
