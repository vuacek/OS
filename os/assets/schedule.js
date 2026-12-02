/* Lyvus OS – výpočet termínů pravidelných plateb (sdílí domovská stránka a aplikace Výdaje). */
(function (g) {
  var FREQ = { m: 'měsíčně', q: 'čtvrtletně', h: 'pololetně', y: 'ročně', once: 'jednorázově' };
  var STEP = { m: 1, q: 3, h: 6, y: 12 };
  var ym = function (y, m) { return y * 100 + m; };
  var parseYm = function (s) { var t = /^(\d{4})-(\d{1,2})/.exec(s || ''); return t ? ym(+t[1], +t[2]) : null; };
  var lastDay = function (y, m) { return new Date(y, m, 0).getDate(); };   // m = 1..12

  /** Platí platba v daném měsíci (y, m 1..12)? */
  function hits(p, y, m) {
    if (!p || p.active === false) return false;
    var k = ym(y, m);
    if (p.freq === 'once') { var d = parseYm(p.date); return d === k; }
    var f = parseYm(p.from), t = parseYm(p.to);
    if (f && k < f) return false;
    if (t && k > t) return false;
    var step = STEP[p.freq] || 1;
    if (step === 1) return true;
    var anchor = Number(p.month) || 1;
    return (((m - anchor) % step) + step) % step === 0;
  }
  /** Datum platby v daném měsíci (nebo null). */
  function dateIn(p, y, m) {
    if (!hits(p, y, m)) return null;
    if (p.freq === 'once') { var d = new Date((p.date || '') + 'T00:00:00'); return isNaN(d) ? null : d; }
    var ld = lastDay(y, m);
    var day = p.day === 'last' ? ld : Math.min(Number(p.day) || 1, ld);
    return new Date(y, m - 1, day);
  }
  /** Všechny termíny mezi from a to (Date, včetně). */
  function occurrences(p, from, to) {
    var out = [];
    for (var y = from.getFullYear(), m = from.getMonth() + 1; ym(y, m) <= ym(to.getFullYear(), to.getMonth() + 1); m++) {
      if (m > 12) { m = 1; y++; }
      var d = dateIn(p, y, m);
      if (d && d >= from && d <= to) out.push(d);
    }
    return out;
  }
  /** Částka za měsíc a za rok. */
  function amountIn(p, y, m) { return hits(p, y, m) ? Number(p.amount) || 0 : 0; }
  function perYear(p, y) { var t = 0; for (var m = 1; m <= 12; m++) t += amountIn(p, y, m); return t; }
  /** Běžná roční částka bez ohledu na začátek/konec (pro průměr na měsíc). */
  function nominalYear(p) {
    if (!p || p.active === false) return 0;
    var a = Number(p.amount) || 0;
    return p.freq === 'once' ? 0 : a * (12 / (STEP[p.freq] || 1));
  }
  g.LyvusSchedule = { FREQ: FREQ, hits: hits, dateIn: dateIn, occurrences: occurrences, amountIn: amountIn, perYear: perYear, nominalYear: nominalYear, parseYm: parseYm };
})(window);
