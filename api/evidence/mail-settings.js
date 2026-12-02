// Nastavení e-mailové schránky z aplikace + test připojení.
// GET  → údaje bez hesla, PUT → uložení, POST → test IMAP (příjem) a SMTP (odesílání).
const store = require('../../lib/evidence/store');
const mail = require('../../lib/evidence/mailcfg');

const clean = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  if (store.missingConfig(cfg).length) return res.status(503).json({ error: 'not_configured' });
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }

  try {
    if (req.method === 'GET') {
      const s = await mail.getStored(cfg);
      const m = await mail.getMailConfig(cfg);
      return res.status(200).json({
        imapHost: s.imapHost || '', imapPort: s.imapPort || '', user: s.user || '',
        smtpHost: s.smtpHost || '', smtpPort: s.smtpPort || '', fromName: s.fromName || '',
        hasPassword: !!s.passEnc && !m.passwordBroken,
        passwordBroken: m.passwordBroken,
        envFallback: !s.imapHost && !!process.env.IMAP_HOST,
        effective: { imapHost: m.imapHost, smtpHost: m.smtpHost, user: m.user, from: m.from },
      });
    }

    let body = req.body;
    if (typeof body === 'string') body = JSON.parse(body || '{}');
    body = body || {};

    if (req.method === 'PUT') {
      const prev = await mail.getStored(cfg);
      const next = {
        imapHost: clean(body.imapHost), imapPort: clean(body.imapPort, 6), user: clean(body.user),
        smtpHost: clean(body.smtpHost), smtpPort: clean(body.smtpPort, 6), fromName: clean(body.fromName, 100),
        passEnc: prev.passEnc || '',
      };
      if (body.clearPassword) next.passEnc = '';
      else if (body.pass) next.passEnc = mail.encrypt(String(body.pass), cfg);
      await mail.saveStored(cfg, next);
      return res.status(200).json({ ok: true });
    }

    if (req.method === 'POST') {
      const m = await mail.getMailConfig(cfg);
      const result = { imap: { ok: false, message: '' }, smtp: { ok: false, message: '' } };
      if (!m.imapHost || !m.user || !m.pass) {
        result.imap.message = 'Chybí server, e-mail nebo heslo.';
        result.smtp.message = result.imap.message;
        return res.status(200).json(result);
      }
      const errText = (e) => String((e && (e.responseText || e.response || e.message)) || e).slice(0, 300);

      try {
        const { ImapFlow } = require('imapflow');
        const client = new ImapFlow({
          host: m.imapHost, port: m.imapPort, secure: m.imapPort === 993,
          auth: { user: m.user, pass: m.pass }, logger: false,
        });
        await client.connect();
        const status = await client.status(m.folder, { messages: true }).catch(() => null);
        await client.logout().catch(() => {});
        result.imap = { ok: true, message: status ? `Připojeno, ve složce ${m.folder} je ${status.messages} e-mailů.` : 'Připojeno.' };
      } catch (e) {
        result.imap.message = errText(e);
      }

      try {
        const nodemailer = require('nodemailer');
        const t = nodemailer.createTransport({
          host: m.smtpHost, port: m.smtpPort, secure: m.smtpPort === 465,
          auth: { user: m.smtpUser, pass: m.smtpPass },
        });
        await t.verify();
        result.smtp = { ok: true, message: `Odesílání funguje (${m.smtpHost}).` };
      } catch (e) {
        result.smtp.message = errText(e);
      }
      return res.status(200).json(result);
    }

    res.setHeader('Allow', 'GET, PUT, POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    return res.status(500).json({ error: 'server_error', message: String(e.message || e) });
  }
};
