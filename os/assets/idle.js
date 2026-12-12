/* Lyvus OS – automatické odhlášení po 15 minutách bez aktivity (platí pro celé OS i všechny aplikace). */
(function () {
  var LIMIT = 15 * 60 * 1000;       // 15 minut
  var WARN = 60 * 1000;             // upozornění minutu předem
  var KEY_ACTIVE = 'lyvus.os.lastActive';
  var PWD_KEYS = ['lyvus.os.pwd', 'cashflow.pwd', 'evidence.pwd'];
  var src = (document.currentScript && document.currentScript.src) || '';
  var root = src ? src.replace(/assets\/idle\.js(\?.*)?$/, '') : '/os/';   // …/os/

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }
  function del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  var loggedIn = function () { return !!get('lyvus.os.pwd'); };

  /* Samooprava: když se styly nenačetly (např. hned po přihlášení prohlížeč ještě neposlal přihlašovací klíč),
     stránka se sama obnoví – nejvýš 2× za sebou. */
  window.addEventListener('load', function () {
    try {
      var cs = getComputedStyle(document.documentElement);
      var ok = (cs.getPropertyValue('--accent') || '').trim() || (cs.getPropertyValue('--bg') || '').trim();
      var KEY = 'lyvus.cssfix';
      if (ok) { sessionStorage.removeItem(KEY); return; }
      var n = Number(sessionStorage.getItem(KEY) || 0);
      if (n >= 2) return;
      sessionStorage.setItem(KEY, String(n + 1));
      setTimeout(function () { location.reload(); }, 400 + n * 800);
    } catch (e) { /* ignore */ }
  });

  /** Odhlášení na serveru (smaže cookie); pak teprve přesměrovat, ať se nevrátíme přihlášení. */
  function serverLogout(then) {
    var done = false;
    var go = function () { if (!done) { done = true; if (then) then(); } };
    try {
      fetch(root + 'api/auth', { method: 'DELETE', credentials: 'same-origin', keepalive: true }).then(go, go);
    } catch (e) { go(); }
    setTimeout(go, 2500);
  }
  function logout() {
    PWD_KEYS.forEach(del);
    del(KEY_ACTIVE);
    serverLogout(function () { location.replace(root + 'login/?timeout=1'); });
  }
  /** Tlačítko Odhlásit ve všech aplikacích. */
  window.lyvusLogout = function () {
    PWD_KEYS.forEach(del);
    del(KEY_ACTIVE);
    serverLogout(function () { location.replace(root + 'login/'); });
  };
  function last() { var v = Number(get(KEY_ACTIVE)); return isFinite(v) && v > 0 ? v : 0; }

  // Hned při otevření stránky: pokud od poslední aktivity uplynulo víc než 15 minut, odhlásit.
  if (loggedIn()) {
    var l = last();
    if (l && Date.now() - l > LIMIT) { logout(); return; }
    if (!l) set(KEY_ACTIVE, String(Date.now()));
  }

  var lastWrite = 0;
  function activity() {
    if (!loggedIn()) return;
    var now = Date.now();
    if (now - lastWrite > 10000) { set(KEY_ACTIVE, String(now)); lastWrite = now; }
    hideWarn();
  }
  ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll', 'input'].forEach(function (ev) {
    window.addEventListener(ev, activity, { passive: true, capture: true });
  });
  var lastMove = 0;
  window.addEventListener('mousemove', function () { var n = Date.now(); if (n - lastMove > 5000) { lastMove = n; activity(); } }, { passive: true });

  // Upozornění minutu před odhlášením
  var warnEl = null;
  function showWarn(sec) {
    if (!warnEl) {
      warnEl = document.createElement('div');
      warnEl.setAttribute('role', 'alert');
      warnEl.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:9999;max-width:92vw;' +
        'background:#2a2113;color:#fcd34d;border:1px solid rgba(245,158,11,.45);border-radius:14px;padding:12px 16px;' +
        'box-shadow:0 12px 30px rgba(0,0,0,.5);font:600 14px/1.4 Inter,system-ui,sans-serif;display:flex;gap:12px;align-items:center;flex-wrap:wrap';
      warnEl.innerHTML = '<span class="idle-txt"></span><button type="button" style="font:inherit;cursor:pointer;border-radius:10px;padding:6px 12px;border:1px solid rgba(252,211,77,.5);background:rgba(252,211,77,.12);color:#fde68a">Zůstat přihlášen</button>';
      warnEl.querySelector('button').addEventListener('click', function () { lastWrite = 0; activity(); });
      document.body.appendChild(warnEl);
    }
    warnEl.querySelector('.idle-txt').textContent = 'Bez aktivity – za ' + sec + ' s vás odhlásím.';
    warnEl.hidden = false;
  }
  function hideWarn() { if (warnEl) warnEl.hidden = true; }

  function check() {
    if (!loggedIn()) { hideWarn(); return; }
    var l = last();
    if (!l) { set(KEY_ACTIVE, String(Date.now())); return; }
    var left = LIMIT - (Date.now() - l);
    if (left <= 0) logout();
    else if (left <= WARN) showWarn(Math.ceil(left / 1000));
    else hideWarn();
  }
  setInterval(check, 1000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
  window.addEventListener('pageshow', check);
  // aktivita v jiné záložce OS
  window.addEventListener('storage', function (e) { if (e.key === KEY_ACTIVE) hideWarn(); if (e.key === 'lyvus.os.pwd' && !e.newValue) location.replace(root + 'login/'); });
})();
