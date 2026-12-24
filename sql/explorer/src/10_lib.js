/* Small helpers of the page script: ordering, exact sums, maps keyed by a
   pair, dates of the database's own clock, number formats. */
'use strict';
const RT = (function () {
  function cmp(a, b) {
    if (Array.isArray(a)) {
      for (let i = 0; i < a.length && i < b.length; i++) { const c = cmp(a[i], b[i]); if (c) return c; }
      return a.length - b.length;
    }
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const eq = (a, b) => Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => eq(x, b[i])) : a === b;
  const has = (x) => x == null ? false : Array.isArray(x) ? x.length > 0 : x instanceof Map || x instanceof Set ? x.size > 0
    : typeof x === 'object' ? (x.constructor !== Object || Object.keys(x).length > 0) : !!x;
  function sort_by(xs, key, rev) {
    if (!key) xs.sort(rev ? (a, b) => cmp(b, a) : cmp);
    else {
      const k = xs.map((x) => [key(x), x]);
      k.sort(rev ? (a, b) => cmp(b[0], a[0]) : (a, b) => cmp(a[0], b[0]));
      for (let i = 0; i < xs.length; i++) xs[i] = k[i][1];
    }
    return xs;
  }
  const sorted = (xs, key, rev) => sort_by([...xs], key, rev);
  function max_by(xs, key, d) { let b, kb, any = false; for (const x of xs) { const k = key ? key(x) : x; if (!any || cmp(k, kb) > 0) { b = x; kb = k; any = true; } } return any ? b : d; }
  function min_by(xs, key, d) { let b, kb, any = false; for (const x of xs) { const k = key ? key(x) : x; if (!any || cmp(k, kb) < 0) { b = x; kb = k; any = true; } } return any ? b : d; }
  function range(a, b, s) { if (b === undefined) { b = a; a = 0; } s = s || 1; const o = []; for (let i = a; s > 0 ? i < b : i > b; i += s) o.push(i); return o; }
  const enumerate = (xs, st) => [...xs].map((x, i) => [i + (st || 0), x]);
  const zip = (...a) => { const n = Math.min(...a.map((x) => x.length)); return range(n).map((i) => a.map((x) => x[i])); };
  const sum = (xs, s) => { let t = s || 0; for (const x of xs) t += x; return t; };
  /* exact float sum (Shewchuk), as Python's math.fsum: the order of the rows never shows in the last digit */
  function fsum(xs) {
    const p = [];
    for (let x of xs) {
      let i = 0;
      for (let y of p) {
        if (Math.abs(x) < Math.abs(y)) { const t = x; x = y; y = t; }
        const hi = x + y, lo = y - (hi - x);
        if (lo) p[i++] = lo;
        x = hi;
      }
      p.length = i; p.push(x);
    }
    let n = p.length, hi = 0;
    if (n > 0) {
      hi = p[--n]; let lo = 0;
      while (n > 0) { const x = hi, y = p[--n]; hi = x + y; const yr = hi - x; lo = y - yr; if (lo) break; }
      if (n > 0 && ((lo < 0 && p[n - 1] < 0) || (lo > 0 && p[n - 1] > 0))) { const y = lo * 2, x = hi + y; if (y === x - hi) hi = x; }
    }
    return hi;
  }
  const mod = (a, b) => ((a % b) + b) % b;
  /* maps and sets keyed by a tuple */
  const TK = (k) => Array.isArray(k) ? k.join('\u0001') : k;
  class TMap extends Map {
    constructor(it) { super(); this.k = new Map(); if (it) for (const [k, v] of it) this.set(k, v); }
    set(k, v) { const t = TK(k); if (!super.has(t)) this.k.set(t, k); return super.set(t, v); }
    get(k) { return super.get(TK(k)); }
    has(k) { return super.has(TK(k)); }
    delete(k) { const t = TK(k); this.k.delete(t); return super.delete(t); }
    keys() { return this.k.values(); }
    *entries() { for (const [t, k] of this.k) yield [k, super.get(t)]; }
    [Symbol.iterator]() { return this.entries(); }
  }
  class TSet extends Set {
    constructor(it) { super(); this.k = new Map(); if (it) for (const k of it) this.add(k); }
    add(k) { const t = TK(k); if (this.k && !super.has(t)) this.k.set(t, k); return super.add(t); }
    has(k) { return super.has(TK(k)); }
    values() { return this.k.values(); }
    [Symbol.iterator]() { return this.k.values(); }
  }
  const setdefault = (d, k, v) => { if (d instanceof Map) { if (!d.has(k)) d.set(k, v); return d.get(k); } if (!(k in d)) d[k] = v; return d[k]; };
  const copy = (x) => Array.isArray(x) ? x.slice() : x instanceof TMap ? new TMap(x) : x instanceof Map ? new Map(x) : x instanceof Set ? new Set(x) : Object.assign({}, x);
  const update = (d, o) => { if (d instanceof Set) { for (const x of o) d.add(x); } else if (d instanceof Map) { for (const [k, v] of (o instanceof Map ? o : Object.entries(o))) d.set(k, v); } else Object.assign(d, o); };
  const set_diff = (a, b) => new Set([...a].filter((x) => !b.has(x)));
  const set_union = (a, b) => new Set([...a, ...b]);
  const set_inter = (a, b) => new Set([...a].filter((x) => b.has(x)));
  const len = (x) => x.length !== undefined ? x.length : x.size !== undefined ? x.size : Object.keys(x).length;
  const iter = (x) => x instanceof Map ? [...x.keys()] : x instanceof Set ? [...x] : Array.isArray(x) || typeof x === 'string' ? x : x[Symbol.iterator] ? [...x] : Object.keys(x);
  const items = (x) => x instanceof Map ? [...x] : Object.entries(x);
  const values = (x) => x instanceof Map ? [...x.values()] : Object.values(x);
  const at = (x, k) => x instanceof Map ? x.get(k) : typeof k === 'number' && k < 0 ? x[x.length + k] : x[k];
  const put_at = (x, k, v) => { if (x instanceof Map) x.set(k, v); else if (typeof k === 'number' && k < 0) x[x.length + k] = v; else x[k] = v; };
  const get = (x, k, d) => { const v = x instanceof Map ? x.get(k) : x[k]; return v === undefined ? (d === undefined ? null : d) : v; };
  const isin = (k, x) => typeof x === 'string' || Array.isArray(x) ? (Array.isArray(k) ? x.some((y) => eq(y, k)) : x.includes(k)) : x instanceof Map || x instanceof Set ? x.has(k) : k in x;
  const pop = (x, k, d) => { if (Array.isArray(x)) return x.splice(k, 1)[0]; const v = get(x, k, d); if (x instanceof Map) x.delete(k); else delete x[k]; return v; };
  const rstrip = (s, c) => { let n = s.length; while (n > 0 && c.includes(s[n - 1])) n--; return s.slice(0, n); };
  const lstrip = (s, c) => { let n = 0; while (n < s.length && c.includes(s[n])) n++; return s.slice(n); };
  const strip = (s, c) => lstrip(rstrip(s, c), c);
  const partition = (s, c) => { const i = s.indexOf(c); return i < 0 ? [s, '', ''] : [s.slice(0, i), c, s.slice(i + c.length)]; };
  const rpartition = (s, c) => { const i = s.lastIndexOf(c); return i < 0 ? ['', '', s] : [s.slice(0, i), c, s.slice(i + c.length)]; };
  const split_n = (s, c, n) => { const o = []; while (n-- > 0) { const i = s.indexOf(c); if (i < 0) break; o.push(s.slice(0, i)); s = s.slice(i + c.length); } o.push(s); return o; };
  const rfind = (s, c, lo, hi) => { const i = s.lastIndexOf(c, (hi === undefined ? s.length : hi) - c.length); return i < lo ? -1 : i; };
  const blen = (s) => { let n = s.length; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 127) n += c < 2048 || (c >= 0xd800 && c < 0xe000) ? 1 : 2; } return n; };
  const count = (s, x) => typeof s === 'string' ? s.split(x).length - 1 : s.filter((y) => eq(y, x)).length;
  const median = (xs) => { const s = sorted(xs), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
  const pyfmt = (f, a) => { let i = 0; return f.replace(/%(%|d|s|\.(\d)f)/g, (m, c, d) => c === '%' ? '%' : c === 'd' ? String(Math.trunc(a[i++])) : c === 's' ? String(a[i++]) : Number(a[i++]).toFixed(+d)); };
  const capitalize = (s) => s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s;
  /* times are seconds since 1970 of the database's own clock */
  const D = (t) => new Date(t * 1000);
  const hour_of = (t) => D(t).getUTCHours(), minute_of = (t) => D(t).getUTCMinutes(), second_of = (t) => D(t).getUTCSeconds();
  const day_of = (t) => D(t).getUTCDate(), month_of = (t) => D(t).getUTCMonth() + 1, year_of = (t) => D(t).getUTCFullYear();
  const trunc_hour = (t) => Math.floor(t / 3600) * 3600, trunc_day = (t) => Math.floor(t / 86400) * 86400;
  const weekday = (t) => mod(Math.floor(t / 86400) + 3, 7);
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  function strftime(t, f) {
    return f.replace(/%(.)/g, (m, c) => ({ Y: () => String(year_of(t)), m: () => p2(month_of(t)), d: () => p2(day_of(t)), H: () => p2(hour_of(t)),
      M: () => p2(minute_of(t)), S: () => p2(second_of(t)), a: () => DAYS[weekday(t)].slice(0, 3), A: () => DAYS[weekday(t)],
      b: () => MONTHS[month_of(t) - 1].slice(0, 3), B: () => MONTHS[month_of(t) - 1], '%': () => '%' })[c]());
  }
  /* f"{x:spec}" */
  function fx(x, spec) {
    if (spec[0] === '%') return strftime(x, spec);
    let m = spec.match(/^0(\d+)d$/); if (m) return String(x).padStart(+m[1], '0');
    m = spec.match(/^\.(\d)f$/); if (m) return Number(x).toFixed(+m[1]);
    if (spec === ',') return String(x).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    if (spec === 'd') return String(x);
    throw new Error('format ' + spec);
  }
  function py_round(x, n) {        /* half to even, as Python's round() */
    if (n) { const s = Number(x).toFixed(n); return Number(s); }
    const f = Math.floor(x), d = x - f; return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
  }
  return { cmp, eq, has, sort_by, sorted, max_by, min_by, range, enumerate, zip, sum, fsum, mod, TMap, TSet, setdefault, copy, update, set_diff, set_union,
    set_inter, len, iter, items, values, at, put_at, get, isin, pop, rstrip, lstrip, strip, partition, rpartition, split_n, median, pyfmt, rfind, blen, count, capitalize,
    hour_of, minute_of, second_of, day_of, month_of, year_of, trunc_hour, trunc_day, weekday, strftime, fx, py_round };
})();
const { cmp, eq, has, sort_by, sorted, max_by, min_by, range, enumerate, zip, sum, fsum, mod, TMap, TSet, setdefault, copy, update, set_diff, set_union,
    set_inter, len, iter, items, values, at, put_at, get, isin, pop, rstrip, lstrip, strip, partition, rpartition, split_n, median, pyfmt, rfind, blen, count, capitalize,
    hour_of, minute_of, second_of, day_of, month_of, year_of, trunc_hour, trunc_day, weekday, strftime, fx, py_round } = RT;
const MD = { q10: (x) => x, ilog10: (x) => Number(Math.abs(x).toExponential().split('e')[1]) };
const mods = {};
/* the literal texts and shared scripts of the classic sections */
const chrome = {
  sql_path: (p) => p,
  put_lines: (p) => LITS.files[p.slice(p.lastIndexOf('/') + 1)],
  /* sql/lib/put_clob_chunked.plsql: a long payload as lines of at most 32500
     characters, each but the last ending on a comma */
  put_clob_chunked: (s) => {
    const out = [];
    for (let pos = 0, take; pos < s.length; pos += take) {
      take = Math.min(32500, s.length - pos);
      if (pos + take < s.length) { const c = s.lastIndexOf(',', pos + take - 1); if (c >= pos) take = c - pos + 1; }
      out.push(s.slice(pos, pos + take));
    }
    return out;
  },
  lib_script: (n) => '<script data-lib="' + n.replace('.plsql', '') + '"></script>'
};
