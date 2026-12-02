// Upstash Redis + přihlášení heslem (bez externích knihoven).
const crypto = require('crypto');

function config() {
  return {
    url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '',
    token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '',
    password: process.env.OS_PASSWORD || process.env.CASHFLOW_PASSWORD || '',
  };
}

function missingConfig(cfg) {
  const missing = [];
  if (!cfg.password) missing.push('OS_PASSWORD');
  if (!cfg.url) missing.push('KV_REST_API_URL');
  if (!cfg.token) missing.push('KV_REST_API_TOKEN');
  return missing;
}

async function redis(cfg, command) {
  const r = await fetch(cfg.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || `Redis HTTP ${r.status}`);
  return j.result;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function passwordOk(req, cfg) {
  let given = req.headers['x-app-password'] || '';
  try { given = decodeURIComponent(given); } catch (_) { /* ponechat */ }
  return !!given && safeEqual(given, cfg.password);
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { config, missingConfig, redis, passwordOk, delay };
