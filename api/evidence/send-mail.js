// Odeslání e-mailu s přílohou (smlouva) přes SMTP vaší schránky.
// Bez vlastního nastavení SMTP se použijí údaje robota (IMAP): imap.xxx → smtp.xxx, stejné jméno a heslo.
const nodemailer = require('nodemailer');
const store = require('../../lib/evidence/store');
const mailcfg = require('../../lib/evidence/mailcfg');

async function smtpConfig(cfg) {
  const m = await mailcfg.getMailConfig(cfg);
  return { host: m.smtpHost, port: m.smtpPort, user: m.smtpUser, pass: m.smtpPass, from: m.from };
}

const isEmail = (s) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(s || '').trim());
const MAX_ATTACHMENT_B64 = 3.5 * 1024 * 1024; // Vercel: tělo požadavku max. 4,5 MB

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  if (store.missingConfig(cfg).length) return res.status(503).json({ error: 'not_configured' });
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }

  const smtp = await smtpConfig(cfg);
  if (req.method === 'GET') return res.status(200).json({ configured: !!(smtp.host && smtp.user && smtp.pass), from: smtp.from });
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ error: 'method_not_allowed' }); }
  if (!smtp.host || !smtp.user || !smtp.pass) return res.status(503).json({ error: 'smtp_not_configured' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body || '{}'); } catch { body = {}; } }
  const to = String(body.to || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (!to.length || !to.every(isEmail)) return res.status(400).json({ error: 'invalid_to', message: 'Neplatná e-mailová adresa příjemce.' });
  const atts = Array.isArray(body.attachments) ? body.attachments : [];
  if (atts.some((a) => !a || typeof a.data !== 'string' || a.data.length > MAX_ATTACHMENT_B64)) {
    return res.status(413).json({ error: 'attachment_too_large', message: 'Příloha je moc velká.' });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host, port: smtp.port, secure: smtp.port === 465,
      auth: { user: smtp.user, pass: smtp.pass },
    });
    // Fakturace: jméno odesílatele = dodavatel, odpovědi jdou na e-mail dodavatele (adresa odesílatele zůstává schránka).
    const addr = (/<([^>]+)>/.exec(smtp.from || '') || [])[1] || smtp.user;
    const fromName = String(body.fromName || '').replace(/["<>\r\n]/g, '').trim().slice(0, 100);
    const replyTo = isEmail(body.replyTo) ? String(body.replyTo).trim() : smtp.user;
    const info = await transporter.sendMail({
      from: fromName ? `"${fromName}" <${addr}>` : smtp.from,
      to,
      bcc: body.copyToMe ? [smtp.user, isEmail(body.replyTo) ? String(body.replyTo).trim() : null].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i) : undefined,
      replyTo,
      subject: String(body.subject || '').slice(0, 300),
      text: String(body.text || ''),
      attachments: atts.map((a) => ({
        filename: String(a.filename || 'priloha').slice(0, 200),
        content: Buffer.from(a.data, 'base64'),
        contentType: a.contentType || undefined,
      })),
    });
    return res.status(200).json({ ok: true, messageId: info.messageId });
  } catch (e) {
    return res.status(502).json({ error: 'smtp_error', message: String((e && (e.response || e.message)) || e) });
  }
};
