/* Python twins of the report's shared PL/SQL helpers (sql/lib/*.plsql) plus
a few Oracle formatting primitives, so the demo generator emits the SAME
markup / number strings the real report does.

Everything here is pure and deterministic.  Keep the rules in lockstep
with the PL/SQL originals named in each docstring. */
mods.helpers = (function () {
  const { ilog10 } = MD;
  /* Oracle ROUND() on the shortest decimal of the number, half away from zero -> fixed notation */
  function _rnd(x, dec) {
    if (x === 0) return dec > 0 ? '0.' + '0'.repeat(dec) : '0';
    const a = Math.abs(x).toExponential(), p = a.indexOf('e');
    let d = a.slice(0, p).replace('.', ''), pt = Number(a.slice(p + 1)) + 1;
    const keep = pt + dec;
    if (keep < 0) { d = ''; pt = 0; }
    else if (keep < d.length) {
      /* ...4999999x at the end of a double is a 5 with the noise of a sum */
      const up = d.charCodeAt(keep) >= 53 || d.length > 14 && /^49{6}/.test(d.slice(keep));
      d = d.slice(0, keep);
      if (up) {
        let i = keep - 1;
        while (i >= 0 && d[i] === '9') i--;
        if (i < 0) { d = '1' + '0'.repeat(keep); pt++; }
        else d = d.slice(0, i) + (d.charCodeAt(i) - 47) + '0'.repeat(keep - 1 - i);
      }
    }
    if (pt < 0) { d = '0'.repeat(-pt) + d; pt = 0; }
    if (d.length < pt) d += '0'.repeat(pt - d.length);
    let fp = d.slice(pt);
    if (dec > 0 && fp.length < dec) fp += '0'.repeat(dec - fp.length);
    return (x < 0 ? '-' : '') + (d.slice(0, pt) || '0') + (dec > 0 ? '.' + fp : '');
  }
  function ora_round(x, dec = 0) { return Number(_rnd(x, dec)); }
  function _group(s) { return s.replace(/\B(?=(\d{3})+$)/g, ','); }
  /* TO_CHAR(x, 'FM[S]999[G]990D000') with dec zero-padded decimals */
  function to_char_fixed(x, dec, group = false, plus = false) {
    if (x == null) return '';
    let s = _rnd(x, dec), neg = s[0] === '-';
    if (neg) s = s.slice(1);
    /* Oracle keeps the sign of a value that rounds to 0 (-0.0) */
    if (neg && Number(s) === 0 && (!plus || x > -1e-12)) neg = false;
    if (group) { const i = s.indexOf('.'); s = i < 0 ? _group(s) : _group(s.slice(0, i)) + s.slice(i); }
    return (neg ? '-' : plus ? '+' : '') + s;
  }
  /* TO_CHAR(x, 'FM...990D0999') -- optional 9s after D are trimmed when
     zero, the first `min_dec` (the 0s) are mandatory; a bare trailing '.'
     is dropped (Oracle FM behaviour). */
  function to_char_trim(x, dec, group = false, plus = false, min_dec = 0) {
    let s = to_char_fixed(x, dec, group, plus);
    if (s.includes('.')) {
      let [ip, , fp] = partition(s, '.');
      fp = rstrip(fp, '0');
      if (fp.length < min_dec) {
        fp = fp + '0'.repeat(min_dec - fp.length);
      }
      s = ip + (fp ? '.' + fp : '');
    }
    return s;
  }
  /* TO_CHAR(x, 'FM99999999990D000000', NLS='.,') -- the JSON/CSV number
     contract used by every data-spark / AWR_DATA payload.  None -> ''. */
  function num6(x) {
    if (x == null) {
      return '';
    }
    return to_char_fixed(x, 6);
  }
  function num6_or_null(x) {
    return x == null ? 'null' : num6(x);
  }
  function to_char_int(x) { return x == null ? '' : String(Number(_rnd(x, 0))); }
  function fmt_num(p) {
    let txt, v;
    if (p == null) {
      return '&mdash;';
    }
    if (p === 0) {
      return '0';
    }
    const sign = p < 0 ? '-' : '';
    const a = Math.abs(p);
    let suf = '';
    if (a >= 1000000000) {
      [v, suf] = [a / 1000000000, ' G'];
    } else if (a >= 1000000) {
      [v, suf] = [a / 1000000, ' M'];
    } else if (a >= 10000) {
      [v, suf] = [a / 1000, ' k'];
    } else {
      v = a;
    }
    if (v >= 1000) {
      txt = to_char_fixed(ora_round(v, 0), 0, true);
    } else if (v >= 100) {
      txt = to_char_fixed(v, 1, true);
    } else if (v >= 10) {
      txt = to_char_fixed(v, 2, true);
    } else if (v >= 1) {
      txt = to_char_fixed(v, 3);
    } else {
      const dec = Math.min(6, 3 - ilog10(v));
      if (ora_round(v, 6) === 0) {
        return sign + '<0.000001';
      }
      txt = to_char_trim(ora_round(v, dec), 6);
      if (txt.startsWith('.')) {
        txt = '0' + txt;
      }
    }
    return sign + txt + suf;
  }
  function fmt_num_title(p) {
    if (p == null) {
      return '';
    }
    return ' title="' + to_char_trim(p, 4, true, undefined, 1) + '"';
  }
  function fmt_int(p) {
    if (p == null) {
      return '&mdash;';
    }
    return to_char_fixed(ora_round(p, 0), 0, true);
  }
  /* sql/lib/fmt_num.plsql fmt_dur: seconds as words of time. */
  function fmt_dur(p, short = 'N') {
    if (p == null) {
      return '&mdash;';
    }
    if (p === 0) {
      return '0 s';
    }
    const sign = p < 0 ? '-' : '';
    const a = Math.abs(p);
    const ms = a * 1000;
    const d1 = (x) => to_char_fixed(ora_round(x, 1), 1);
    const i0 = (x) => String(Math.trunc(ora_round(x, 0)));
    if (ora_round(ms, 0) < 1000) {
      if (ms >= 9.95) {
        return sign + i0(ms) + ' ms';
      }
      if (ora_round(ms, 1) === 0) {
        return sign + '<0.1 ms';
      }
      return sign + d1(ms) + ' ms';
    }
    if (ora_round(a, 1) < 60) {
      return sign + d1(a) + ' s';
    }
    if (short === 'Y') {
      if (ora_round(a / 60, 0) < 60) {
        return sign + i0(a / 60) + ' m';
      }
      const h_ = a / 3600;
      if (ora_round(h_, 1) < 10) {
        return sign + d1(h_) + ' h';
      }
      if (ora_round(h_, 0) < 48) {
        return sign + i0(h_) + ' h';
      }
      const d_ = a / 86400;
      return sign + (ora_round(d_, 1) < 10 ? d1(d_) : i0(d_)) + ' d';
    }
    let r = Math.trunc(ora_round(a, 0));
    if (r < 3600) {
      return sign + String(Math.floor(r / 60)) + ' m' + (has(mod(r, 60)) ? ' ' + String(mod(r, 60)) + ' s' : '');
    }
    r = Math.trunc(ora_round(a / 60, 0));
    if (r < 2880) {
      return sign + String(Math.floor(r / 60)) + ' h' + (mod(r, 60) ? ' ' + String(mod(r, 60)) + ' m' : '');
    }
    r = Math.trunc(ora_round(a / 3600, 0));
    return sign + String(Math.floor(r / 24)) + ' d' + (has(mod(r, 24)) ? ' ' + String(mod(r, 24)) + ' h' : '');
  }
  /* Twin of sql/lib/load_pairs_cte.sql: the LOAD rows 'DB time' / 'DB CPU'
     are TIME MODEL statistics (DBA_HIST_SYSSTAT has no 'DB CPU' row), read
     from m.time_model (microseconds) / 1e4 = centiseconds; every other LOAD
     name is the SYSSTAT total m.load.  None when the stat is absent. */
  const TIME_MODEL_LOAD = ['DB time', 'DB CPU'];
  function load_total(m, stat) {
    if (TIME_MODEL_LOAD.includes(stat)) {
      const v = m.time_model.get(stat) ?? null;
      return v == null ? null : v / 10000;
    }
    return m.load.get(stat) ?? null;
  }
  /* AVG / STDDEV (sample, n-1) / COUNT over non-None values -- Oracle
     STDDEV returns 0 for one value and for identical values. */
  function mean_sd(vals) {
    const v = vals.filter((x) => x != null);
    const n = v.length;
    if (n === 0) {
      return [null, null, 0];
    }
    /* math.fsum, not sum(): the built-in sum() of floats is not bit-identical
       across Python versions; a 1-ulp sd broke an exact z tie (rows reordered on 3.14).
       (x - mu) * (x - mu), not ** 2: float pow() is libm's and differs by an ulp between macOS and Linux. */
    const mu = fsum(v) / n;
    if (n < 2) {
      return [mu, 0, n];
    }
    const var_ = fsum(v.map((x) => (x - mu) * (x - mu))) / (n - 1);
    let sd = Math.sqrt(var_);
    /* Oracle's decimal arithmetic yields STDDEV = 0 for identical values;
       binary floats leave tilde1e-16 residue that would blow z up to 1e15. */
    if (sd <= 1e-09 * Math.abs(mu)) {
      sd = 0;
    }
    return [mu, sd, n];
  }
  /* z over the floored sigma max(sd, 2% of |mu|) (v1.5.0), % delta. */
  function z_and_pct(cur, mu, sd) {
    let z;
    if (cur == null || mu == null || sd == null) {
      z = null;
    } else {
      const den = Math.max(sd, 0.02 * Math.abs(mu));
      z = den === 0 ? null : (cur - mu) / den;
    }
    const pct = cur == null || mu == null || mu === 0 ? null : (cur - mu) / Math.abs(mu) * 100;
    return [z, pct];
  }
  /* Compatibility shim over policy_bucket() (sql/lib/metric_policy.plsql);
     `dir` is ignored -- the policy decides the direction. */
  function bucket_of(cur, n, sd, z, pct = null, share = null, dir = '-', demote = false, mu = null, domain = 'SQL', name = null, cls = null) {
    return policy_bucket(domain, name, cls, cur, mu, sd, n, share, demote);
  }
  const BUCKET_CLS = { large: 'crit', moderate: 'warn', typical: 'ok', improved: 'imp', noted: 'note' };
  function bucket_cls(bucket) {
    return BUCKET_CLS[bucket] ?? 'skip';
  }
  function sigma_flag(mu, sd) {
    if (mu == null || sd == null) {
      return false;
    }
    return mu === 0 && sd === 0 || mu !== 0 && sd < 0.01 * Math.abs(mu);
  }
  /* FMS99990D00 (dec=2) or FMS99990D0 (dec=1) with the >99 clamp. */
  function z_txt(z, dec = 2) {
    if (z == null) {
      return '&mdash;';
    }
    if (z > 99) {
      return '&gt;+99';
    }
    if (z < -99) {
      return '&lt;&minus;99';
    }
    return to_char_fixed(z, dec, undefined, true);
  }
  /* F5 direction-glyph rendering of a % delta (FM99990D0). */
  function pct_txt(pct) {
    if (pct == null) {
      return '&mdash;';
    }
    if (pct < 0) {
      return '&#9660; ' + to_char_fixed(Math.abs(pct), 1) + '%';
    }
    return '&#9650; ' + to_char_fixed(pct, 1) + '%';
  }
  const SIG_BADGE = ' <span class="badge sig" title="baseline barely moved: &sigma; below 1% of mean (floored to 2% for z); read the % delta instead">&sigma;&approx;0</span>';
  const IMM_BADGE = ' <span class="badge sig" title="|z| above 2 but the move is below this metric&#39;s materiality floor (sql/lib/metric_policy.plsql)">immaterial</span>';
  /* 07's variant of the immaterial badge (different wording of the title) */
  const IMM_BADGE_07 = ' <span class="badge sig" title="|z| above 2 but the move is below this metric&#39;s materiality floor (sql/lib/metric_policy.plsql)">immaterial</span>';
  /* sql/lib/score_cells.plsql score_cells(): the four band cells (v1.6.0). */
  function score_cells(cur, mu, sd, n, share = null, domain = 'SQL', name = null, cls = null, demote = false) {
    const bucket = policy_bucket(domain, name, cls, cur, mu, sd, n, share, demote);
    const note = demote && bucket === 'moderate' ? '<span class="imm" title="part of a table-wide shift; see the note above the table">table-wide shift</span>' : '';
    return band_cells(cur, mu, sd, n, bucket, 'N', note);
  }
  function band_z(cur, mu, sd) {
    if (cur == null || mu == null || sd == null) {
      return null;
    }
    const den = Math.max(sd, 0.02 * Math.abs(mu));
    return den === 0 ? null : (cur - mu) / den;
  }
  function band_ztxt(z, cap = 99) {
    if (z == null) {
      return '&mdash;';
    }
    if (z > cap) {
      return '&gt;+' + String(cap) + '&sigma;';
    }
    if (z < -cap) {
      return '&lt;&minus;' + String(cap) + '&sigma;';
    }
    if (ora_round(z, 1) < 0) {
      return '&minus;' + to_char_fixed(Math.abs(z), 1) + '&sigma;';
    }
    return '+' + to_char_fixed(Math.abs(z), 1) + '&sigma;';
  }
  function band_sev(bucket) {
    return { large: 's-large', moderate: 's-moderate', improved: 's-improved' }[bucket] ?? 's-typical';
  }
  const _BAND_LAB = { large: 'large finding', moderate: 'moderate finding', improved: 'improved', noted: 'noted', typical: 'normal' };
  function band_span(z, bucket, size = null, twin = 'N', zcap = 99) {
    let lab;
    const sz = size ? ' ' + size : '';
    if (bucket === 'flat baseline') {
      return '<span class="bd s-flat' + sz + '" role="img" aria-label="flat baseline, prior sigma is zero"><b class="ov">flat, &sigma; = 0</b></span>';
    }
    if (z == null || ['insufficient history', 'n/a'].includes(bucket)) {
      lab = { 'insufficient history': 'too little history', 'n/a': 'no current value' }[bucket] ?? 'not scored';
      return '<span class="bd na' + sz + '" role="img" aria-label="' + lab + '"><b class="ov">' + lab + '</b></span>';
    }
    let x = (z + 4) / 12;
    let [pin, ov] = ['', ''];
    if (x > 1) {
      [x, pin, ov] = [1, ' po', '<b class="ov">' + band_ztxt(z, zcap) + '</b>'];
    } else if (x < 0) {
      [x, pin, ov] = [0, ' pu', '<b class="ov">' + band_ztxt(z, zcap) + '</b>'];
    }
    lab = _BAND_LAB[bucket] ?? 'not scored';
    return '<span class="bd ' + band_sev(bucket) + sz + pin + (twin === 'Y' ? ' twn' : '') + '" style="--x:' + to_char_fixed(x, 3) + '" role="img" aria-label="' + lab + ', z ' + band_ztxt(z, zcap) + '"><i></i>' + ov + '</span>';
  }
  function delta_span(cur, mu, bucket, plain = 'N') {
    let txt;
    if (bucket === 'flat baseline') {
      return '<span class="d s-flat">&mdash;</span>';
    }
    if (cur == null || mu == null || mu === 0) {
      return '<span class="d s-na">&mdash;</span>';
    }
    const q = cur / mu;
    if (mu > 0 && q >= 2) {
      txt = '&#9650; &times;' + (q < 100 ? to_char_fixed(q, 1) : to_char_fixed(ora_round(q, 0), 0));
    } else {
      const pct = (cur - mu) / Math.abs(mu) * 100;
      txt = (pct >= 0 ? '&#9650; ' : '&#9660; ') + to_char_fixed(Math.abs(pct), 1) + '%';
    }
    return '<span class="d ' + (plain === 'Y' ? 's-plain' : band_sev(bucket)) + '">' + txt + '</span>';
  }
  /* sql/lib/band_glyph.plsql lib_ls: the evidence library row text. */
  function lib_ls(sec_id, html) {
    return '<script>if(window.AWR_ls)AWR_ls("' + sec_id + '","' + html.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '");</script>';
  }
  /* 07_summary.sql json_num: a number as a JSON token ('.' decimal, no
     exponent, trailing zeros dropped, null for None / 1e15 and up). */
  function json_num(v, dec = 6) {
    if (v == null || Math.abs(v) >= 1000000000000000) {
      return 'null';
    }
    let t = to_char_fixed(ora_round(v, dec), 6);
    if (t.includes('.')) {
      t = rstrip(rstrip(t, '0'), '.');
    }
    return t;
  }
  /* sql/lib/band_glyph.plsql lib_news: what the library row's status is about (plan 040). */
  function lib_news(sec_id, news) {
    return '<script>(function(){var s=document.getElementById("' + sec_id + '");if(s)s.setAttribute("data-news","' + news + '");})();</script>';
  }
  function range_txt(mu, sd) {
    if (mu == null || sd == null) {
      return '&mdash;';
    }
    const den = Math.max(sd, 0.02 * Math.abs(mu));
    return fmt_num(Math.max(0, mu - 2 * den)) + '&ndash;' + fmt_num(mu + 2 * den);
  }
  const BAND_HEAD = '<th class="num c-rng" title="prior mean &plusmn; 2&sigma;, in the row&#39;s own unit">Normal range</th><th class="c-band" title="Current, in &sigma; from the prior mean. Shaded = normal (&plusmn;1&sigma;, &plusmn;2&sigma;); ticks at &plusmn;2&sigma; and &plusmn;3&sigma;.">vs normal, in &sigma;<span class="bd-ax" aria-hidden="true"><em style="--x:.167">&minus;2</em><em style="--x:.333">0</em><em style="--x:.500">+2</em><em style="--x:.583">+3</em><em class="end" style="--x:1">+8&sigma;</em></span></th><th class="num c-z">z</th><th class="num c-d">&Delta; vs mean</th>';
  function band_head() {
    return BAND_HEAD;
  }
  function band_cells(cur, mu, sd, n, bucket, twin = 'N', note = '', plain = 'N') {
    const z = band_z(cur, mu, sd);
    let nt = '';
    if (bucket === 'typical' && z != null && Math.abs(z) > 2) {
      nt += '<span class="imm" title="|z| above 2 but the move is below this metric&#39;s materiality floor (sql/lib/metric_policy.plsql)">immaterial</span>';
    } else if (['improved', 'noted'].includes(bucket)) {
      nt += '<span class="imm">' + bucket + '</span>';
    } else if (bucket === 'insufficient history') {
      nt += '<span class="imm" title="fewer than 3 prior valid windows">n &lt; 3</span>';
    }
    if (sigma_flag(mu, sd)) {
      nt += '<span class="imm" title="baseline barely moved: &sigma; below 1% of mean (floored to 2% for z); read the &Delta; instead">&sigma;&approx;0</span>';
    }
    return '<td class="num c-rng">' + range_txt(mu, sd) + '</td><td class="c-band">' + band_span(z, bucket, null, twin) + '</td><td class="num c-z">' + band_ztxt(z) + '</td><td class="num c-d">' + delta_span(cur, mu, bucket, plain) + nt + (note || '') + '</td>';
  }
  /* the three tables of the PL/SQL includes: metric_policy, finding_hints, baseline_conf */
  const _POLICY = new TMap(TABLES.policy);
  const HINT_TEXT = TABLES.hint_text, HINT_SQL = TABLES.hint_sql;
  /* hint_fill() of sql/lib/finding_hints.plsql (t0 / t1: the Current
     window's nominal start / end as 'YYYY-MM-DD HH:MM:SS'; insts: its valid
     instances when one was skipped, never in the single-instance model). */
  function hint_fill(tpl, dbid, begin, end, inst, sqlid = null, ph1 = null, ph2 = null, insts = null, t0 = null, t1 = null, dbids = null) {
    if (tpl == null) {
      return null;
    }
    const s = (v) => v == null ? '' : String(v);
    let v = tpl.replaceAll('#INST#', has(insts) ? ' AND instance_number IN (' + insts + ')' : inst && inst > 0 ? ' AND instance_number = ' + String(inst) : '');
    v = v.replaceAll('#T0#', 'TIMESTAMP \'' + s(t0) + '\'').replaceAll('#T1#', 'TIMESTAMP \'' + s(t1) + '\'');
    v = v.replaceAll('#DBIDS#', s(dbids));
    v = v.replaceAll('#SQLID#', s(sqlid)).replaceAll('#PH1#', s(ph1)).replaceAll('#PH2#', s(ph2));
    v = v.replaceAll('#DBID#', s(dbid)).replaceAll('#B0#', s(begin));
    v = v.replaceAll('#B#', s(begin == null ? null : begin + 1)).replaceAll('#E#', s(end));
    return v.replaceAll('#NL#', '\n');
  }
  /* hint_block() of sql/lib/finding_hints.plsql. */
  function hint_block(rule, key, sql) {
    if (rule == null || !(rule in HINT_TEXT)) {
      return '';
    }
    return '<div class="fc-hint" data-hint="' + rule + '"><p><b>What this usually means.</b> ' + HINT_TEXT[rule] + '</p>' + (sql ? '<p class="fc-next">Next step (read-only):</p><div class="codewrap" style="position:relative"><button type="button" class="copy-btn" data-copy="#hq-' + key + '">Copy</button><pre id="hq-' + key + '" class="sql">' + esc(sql) + '</pre></div>' : '') + '</div>';
  }
  /* (family, canonical, dir, min_pct, min_abs) -- metric_policy(). */
  function metric_policy(domain, name, cls = null) {
    let v;
    if (domain === 'WAIT') {
      const c = cls || (name && name.startsWith('Wait class: ') ? name.slice('Wait class: '.length) : null) || 'Other';
      v = (_POLICY.get(['WAIT:event', name]) ?? null) || (_POLICY.get(['WAIT:class', c]) ?? null) || at(_POLICY, ['WAIT:default', null]);
      return ['WAIT:' + c].concat(v.slice(1));
    }
    v = (_POLICY.get([domain, name]) ?? null) || (_POLICY.get(['DEFAULT', domain]) ?? null) || at(_POLICY, ['DEFAULT', null]);
    return v;
  }
  /* policy_bucket() of sql/lib/metric_policy.plsql. */
  function policy_bucket(domain, name, cls, cur, mu, sd, n, share = null, demote = false) {
    if (cur == null) {
      return 'n/a';
    }
    if ((n || 0) < 3) {
      return 'insufficient history';
    }
    if (mu == null || sd == null) {
      return 'flat baseline';
    }
    const den = Math.max(sd, 0.02 * Math.abs(mu));
    if (den === 0) {
      return 'flat baseline';
    }
    const z = (cur - mu) / den;
    if (Math.abs(z) <= 2) {
      return 'typical';
    }
    const [fam, canon, d, min_pct, min_abs] = metric_policy(domain, name, cls);
    const pct = mu === 0 ? null : (cur - mu) / Math.abs(mu) * 100;
    if (pct != null && Math.abs(pct) < (min_pct == null ? 10 : min_pct)) {
      return 'typical';
    }
    if (min_abs != null) {
      if (domain === 'WAIT') {
        if (share != null && share < min_abs) {
          return 'typical';
        }
      } else if (Math.max(Math.abs(cur), Math.abs(mu)) < min_abs) {
        return 'typical';
      }
    } else if (domain === 'WAIT' && share != null && share < 0.02) {
      return 'typical';
    }
    if (d === 'INFO') {
      return 'noted';
    }
    if (d === 'UP' && cur < mu || d === 'DOWN' && cur > mu) {
      return 'improved';
    }
    const raw = Math.abs(z) > 3 ? 'large' : 'moderate';
    if (demote && raw === 'large') {
      return 'moderate';
    }
    return raw;
  }
  function finding_family(domain, name, cls = null) {
    const fam = metric_policy(domain, name, cls)[0];
    return fam === 'OTHER' ? ('OTHER:' + name).slice(0, 64) : fam;
  }
  function is_canonical(domain, name) {
    return metric_policy(domain, name)[1];
  }
  /* Legacy view of the policy direction: 'Y' for UP, '-' otherwise. */
  function higher_is_worse(domain, name) {
    return metric_policy(domain, name)[2] === 'UP' ? 'Y' : '-';
  }
  /* DBMS_XMLGEN.CONVERT(s): & < > " ' escaped. */
  function esc(s) {
    if (s == null) {
      return '';
    }
    return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll('\'', '&apos;');
  }
  function json_escape(s) {
    if (s == null) {
      return '';
    }
    return String(s).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\x0d', ' ').replaceAll('\n', ' ').replaceAll('<', '\\u003c');
  }
  const _ESS = { LOAD: new Set(['DB time', 'DB CPU', 'redo size', 'session logical reads', 'physical reads', 'physical writes', 'execute count', 'user commits', 'parse count (hard)']), METRIC: new Set(['Average Active Sessions', 'SQL Service Response Time', 'Database CPU Time Ratio', 'Database Wait Time Ratio', 'Host CPU Utilization (%)', 'Average Synchronous Single-Block Read Latency', 'Executions Per Sec', 'User Calls Per Sec', 'User Commits Per Sec', 'Logical Reads Per Sec', 'Hard Parse Count Per Sec']), WAIT: new Set(['db file sequential read', 'db file scattered read', 'direct path read', 'direct path read temp', 'direct path write temp', 'log file sync', 'log file parallel write', 'buffer busy waits', 'read by other session', 'free buffer waits', 'enq: TX - row lock contention', 'library cache: mutex X', 'cursor: pin S wait on X', 'latch: cache buffers chains', 'latch: shared pool', 'resmgr:cpu quantum', 'log file switch (checkpoint incomplete)', 'db file parallel write', 'db file async I/O submit', 'gc buffer busy acquire', 'gc buffer busy release', 'gc cr block busy', 'gc current block busy']) };
  /* sql/lib/anchor_id.plsql: lower-case, non [a-z0-9] runs -> '-', trimmed, 64 max. */
  function anchor_id(prefix, name) {
    let v = (name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    v = v.replace(/^-+|-+$/g, '');
    return prefix + '-' + v.slice(0, 64);
  }
  /* sql/lib/anchor_id.plsql file_anchor(): parent directory + file name. */
  function file_anchor(path) {
    const m = (path || '').match(/[^\/\\]*[\/\\]?[^\/\\]+$/);
    return anchor_id('fl', m.length > 0 ? m[0] : path);
  }
  /* sql/lib/anchor_id.plsql param_anchor(): one hyphen per leading '_'. */
  function param_anchor(name) {
    const n = (name || '').length - lstrip(name || '', '_').length;
    return anchor_id('pa' + '-'.repeat(n), name);
  }
  /* sql/lib/anchor_id.plsql anchor_uniq(): memo = {name: id} (the CLOB). */
  function anchor_uniq(pid, name, memo) {
    if (memo.has(name)) {
      return memo.get(name);
    }
    const used = new Set(memo.values());
    let [v, n] = [pid, 1];
    while (used.has(v)) {
      n += 1;
      v = pid + '-' + String(n);
    }
    memo.set(name, v);
    return v;
  }
  /* sql/lib/anchor_id.plsql finding_anchor(): the 07 findings row id. */
  function finding_anchor(domain, name) {
    return anchor_id('fr-' + domain.slice(0, 1).toLowerCase(), name);
  }
  function is_essential(domain, name) {
    if (!name) {
      return 'N';
    }
    return (_ESS[domain] ?? []).has(name) ? 'Y' : 'N';
  }
  const _ORA_SCHEMAS = new Set(['SYS', 'SYSTEM', 'SYSAUX', 'SYSBACKUP', 'SYSDG', 'SYSKM', 'SYSRAC', 'SYS$UMF', 'DBSNMP', 'DBSFWUSER', 'APPQOSSYS', 'AUDSYS', 'GSMADMIN_INTERNAL', 'GSMCATUSER', 'GSMUSER', 'GGSYS', 'XDB', 'ANONYMOUS', 'XS$NULL', 'CTXSYS', 'MDSYS', 'MDDATA', 'ORDSYS', 'ORDDATA', 'ORDPLUGINS', 'SI_INFORMTN_SCHEMA', 'WMSYS', 'OLAPSYS', 'EXFSYS', 'OUTLN', 'DVSYS', 'DVF', 'LBACSYS', 'OJVMSYS', 'ORACLE_OCM', 'REMOTE_SCHEDULER_AGENT', 'DGPDB_INT', 'SPATIAL_CSW_ADMIN_USR', 'SPATIAL_WFS_ADMIN_USR', 'FLOWS_FILES', 'APEX_PUBLIC_USER']);
  function is_oracle_schema(schema) {
    if (!schema) {
      return 'N';
    }
    const s = String(schema).trim().toUpperCase();
    if (_ORA_SCHEMAS.has(s) || s.startsWith('APEX_') || s.startsWith('FLOWS_')) {
      return 'Y';
    }
    return 'N';
  }
  const _DY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const _DAY = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const _MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /* 'YYYY-MM-DD HH24:MI' */
  function ts_min(dt) {
    return strftime(dt, '%Y-%m-%d %H:%M');
  }
  /* 'YYYY-MM-DD HH24:MI:SS' */
  function ts_sec(dt) {
    return strftime(dt, '%Y-%m-%d %H:%M:%S');
  }
  /* 'YYYY-MM-DD Dy HH24:MI' */
  function ts_dy_min(dt) {
    return '' + fx(dt, '%Y-%m-%d') + ' ' + _DY[weekday(dt)] + ' ' + fx(dt, '%H:%M');
  }
  /* 'Mon DD' */
  function mon_dd(dt) {
    return '' + _MON[month_of(dt) - 1] + ' ' + fx(dt, '%d');
  }
  /* 'Mon DD HH24:MI' */
  function mon_dd_hm(dt) {
    return '' + at(_MON, month_of(dt) - 1) + ' ' + fx(dt, '%d') + ' ' + fx(dt, '%H:%M');
  }
  function dy(dt) {
    return _DY[weekday(dt)];
  }
  /* TRIM(TO_CHAR(d,'Day')) */
  function day_name(dt) {
    return _DAY[weekday(dt)];
  }
  function hh24(dt) {
    return strftime(dt, '%H:%M');
  }
  /* ','-joined num6 values, None -> null_token (positional slots kept). */
  function csv_num6(vals, null_token = '') {
    return vals.map((v) => v == null ? null_token : num6(v)).join(',');
  }
  function card_group(family) {
    if (['READ_IO', 'SCANS', 'LOGICAL_IO', 'WAIT:User I/O'].includes(family)) {
      return 'IO';
    }
    if (['DB_TIME', 'CPU_WAIT_RATIO', 'RESPONSE'].includes(family)) {
      return 'DBTIME';
    }
    if (['WAIT:Network', 'NETWORK'].includes(family)) {
      return 'NET';
    }
    if (['WAIT:Commit', 'COMMIT'].includes(family)) {
      return 'COMMIT';
    }
    if (['PARSE', 'HARD_PARSE', 'CURSORS'].includes(family)) {
      return 'PARSE';
    }
    if (['WRITE_IO', 'REDO', 'WAIT:System I/O'].includes(family)) {
      return 'WRITE';
    }
    return family;
  }
  const _CARD_PRIMARY = { IO: 'READ_IO', DBTIME: 'DB_TIME', NET: 'WAIT:Network', COMMIT: 'WAIT:Commit', PARSE: 'HARD_PARSE', WRITE: 'WRITE_IO' };
  function card_primary(group) {
    return _CARD_PRIMARY[group] ?? group;
  }
  function card_label(group) {
    const fixed = { IO: 'Physical I/O', DBTIME: 'DB time', NET: 'Network', COMMIT: 'Commit', PARSE: 'Parsing', WRITE: 'Writes and redo', CPU: 'CPU' };
    if (group in fixed) {
      return fixed[group];
    }
    if (group.startsWith('WAIT:')) {
      return group.slice(5) + ' waits';
    }
    if (group.startsWith('OTHER:')) {
      return group.slice(6);
    }
    return iter(group.replaceAll('_', ' ').split(' ')).map((w) => capitalize(w)).join(' ');
  }
  function card_id(group) {
    const v = group.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    return 'f-' + v.replace(/^-+|-+$/g, '').slice(0, 48);
  }
  const _METRIC_LABEL = { 'physical reads': 'Physical reads', 'physical read total bytes': 'Physical read bytes', 'Physical Read Total IO Requests Per Sec': 'Read I/O requests', 'Physical Write Total IO Requests Per Sec': 'Write I/O requests', 'session logical reads': 'Logical reads', 'table scans (long tables)': 'Table scans (long tables)', 'table fetch by rowid': 'Rowid fetches', 'DB time': 'DB time', 'DB CPU': 'DB CPU', 'CPU used by this session': 'CPU used', 'Database Wait Time Ratio': 'Wait time ratio', 'Database CPU Time Ratio': 'CPU time ratio', 'SQL Service Response Time': 'SQL response time', 'Average Active Sessions': 'Average active sessions', 'Host CPU Utilization (%)': 'Host CPU', 'Average Synchronous Single-Block Read Latency': 'Single-block read latency', 'execute count': 'Executions', 'user calls': 'User calls', 'user commits': 'User commits', 'user rollbacks': 'User rollbacks', 'redo size': 'Redo generated', 'redo writes': 'Redo writes', 'physical writes': 'Physical writes', 'physical write total bytes': 'Write volume', 'parse count (hard)': 'Hard parses', 'parse count (total)': 'Parses (total)', 'parse count (failures)': 'Parse failures', 'Session Count': 'Sessions', 'logons cumulative': 'Logons', 'opened cursors cumulative': 'Cursors opened', 'sorts (disk)': 'Sorts (disk)', 'sorts (memory)': 'Sorts (memory)', 'sorts (rows)': 'Sorted rows', 'bytes sent via SQL*Net to client': 'Bytes to clients', 'bytes received via SQL*Net from client': 'Bytes from clients', 'Network Traffic Volume Per Sec': 'Network volume', 'redo size for lost write detection': 'Lost-write redo' };
  function metric_label(domain, name) {
    if (domain === 'WAIT') {
      return name.replace(/^Wait class: /g, '') + ' waits';
    }
    if (name in _METRIC_LABEL) {
      return _METRIC_LABEL[name];
    }
    return name.slice(0, 1).toUpperCase() + name.slice(1);
  }
  function metric_unit(domain, name) {
    if (domain === 'WAIT') {
      return 'AAS';
    }
    if (domain === 'LOAD') {
      if (['DB time', 'DB CPU', 'CPU used by this session'].includes(name)) {
        return 'AAS';
      }
      if (name.includes('bytes') || name.startsWith('redo size')) {
        return 'B/s';
      }
      return '/s';
    }
    if (name === 'SQL Service Response Time') {
      return 'ms/call';
    }
    if (name === 'Session Count') {
      return 'sessions';
    }
    if (name === 'Average Active Sessions') {
      return 'AAS';
    }
    if (name.includes('Latency')) {
      return 'ms';
    }
    if (name.includes('(%)') || name.includes('Ratio')) {
      return '%';
    }
    if (name.endsWith('Bytes Per Sec') || name === 'Network Traffic Volume Per Sec') {
      return 'B/s';
    }
    return '/s';
  }
  function metric_scale(domain, name) {
    if (domain === 'LOAD' && ['DB time', 'DB CPU', 'CPU used by this session'].includes(name)) {
      return 0.01;
    }
    if (domain === 'METRIC' && name === 'SQL Service Response Time') {
      return 10;
    }
    return 1;
  }
  function _mul(v, s) {
    return v == null ? null : v * s;
  }
  function fv_num(v, unit) {
    if (unit === 'B/s' && v != null) {
      const a = Math.abs(v);
      return fmt_num(a >= 1000000000 ? v / 1000000000 : a >= 1000000 ? v / 1000000 : a >= 1000 ? v / 1000 : v);
    }
    return fmt_num(v);
  }
  function fv_unit(v, unit) {
    if (unit === 'B/s' && v != null) {
      const a = Math.abs(v);
      return a >= 1000000000 ? 'GB/s' : a >= 1000000 ? 'MB/s' : a >= 1000 ? 'kB/s' : 'B/s';
    }
    return unit;
  }
  function fv(v, unit) {
    if (v == null) {
      return '&mdash;';
    }
    if (unit === 'dur') {
      return fmt_dur(v);
    }
    const u = fv_unit(v, unit);
    return fv_num(v, unit) + (!u ? '' : u.startsWith('/') ? u : ' ' + u);
  }
  function fv_range(mu, sd, unit) {
    if (mu == null || sd == null) {
      return '&mdash;';
    }
    const den = Math.max(sd, 0.02 * Math.abs(mu));
    const hi = mu + 2 * den;
    const lo = Math.max(0, mu - 2 * den);
    if (unit === 'dur') {
      return fmt_dur(lo) + '&ndash;' + fmt_dur(hi);
    }
    if (unit === 'B/s') {
      const a = Math.abs(hi);
      const div = a >= 1000000000 ? 1000000000 : a >= 1000000 ? 1000000 : a >= 1000 ? 1000 : 1;
      return fmt_num(lo / div) + '&ndash;' + fv(hi, 'B/s');
    }
    return fmt_num(lo) + '&ndash;' + fv(hi, unit);
  }
  /* finding_cards.plsql nbu(): a value and its unit never part at a line
     break (every space right after a digit becomes &nbsp;). */
  function nbu(s) {
    return s.replace(/([0-9]) /g, '$1&nbsp;');
  }
  function time_split(dbt_cur, dbt_mu, cpu_cur, cpu_mu) {
    if ([dbt_cur, dbt_mu, cpu_cur, cpu_mu].includes(null)) {
      return null;
    }
    const x = dbt_cur - dbt_mu;
    if (x <= 0) {
      return null;
    }
    const c = (cpu_cur - cpu_mu) / x;
    return c <= 0.1 ? 'W' : c <= 0.4 ? 'w' : c >= 0.6 ? 'c' : 'm';
  }
  function move_txt(cur, mu, bucket) {
    const cls = band_sev(bucket);
    if (cur == null || mu == null || mu === 0) {
      return 'moved';
    }
    const q = cur / mu;
    if (mu > 0 && q >= 2) {
      return '<span class="d ' + cls + '">' + (q < 100 ? to_char_fixed(q, 1) : to_char_fixed(ora_round(q, 0), 0)) + '&times;</span> normal';
    }
    const pct = (cur - mu) / Math.abs(mu) * 100;
    return (pct >= 0 ? 'up ' : 'down ') + '<span class="d ' + cls + '">' + to_char_fixed(Math.abs(pct), 1) + '%</span>';
  }
  function ent(html, aid, kind) {
    return '<a class="ent" href="#' + aid + '" data-ent="' + kind + '">' + html + '</a>';
  }
  function sev_rank(bucket) {
    return { large: 2, moderate: 1 }[bucket] ?? 0;
  }
  function lead_better(group, bkt_a, fam_a, z_a, bkt_b, fam_b, z_b, lab_a = null, lab_b = null) {
    if (sev_rank(bkt_a) !== sev_rank(bkt_b)) {
      return sev_rank(bkt_a) > sev_rank(bkt_b);
    }
    const [pa, pb] = [Math.trunc(fam_a === card_primary(group)), Math.trunc(fam_b === card_primary(group))];
    if (pa !== pb) {
      return pa > pb;
    }
    const [za, zb] = [py_round(Math.abs(z_a || 0), 6), py_round(Math.abs(z_b || 0), 6)];
    if (za !== zb) {
      return za > zb;
    }
    return (lab_a || 'x'.repeat(999)).length < (lab_b || 'x'.repeat(999)).length;
  }
  function card_before(sev_a, z_a, sev_b, z_b) {
    if (sev_a !== sev_b) {
      return sev_a > sev_b;
    }
    return (z_a || 0) > (z_b || 0);
  }
  function impact_group(domain, name, family) {
    if (domain === 'LOAD' && name === 'DB time') {
      return 'DBTIME';
    }
    if (domain === 'LOAD' && name === 'DB CPU') {
      return 'CPU';
    }
    if (domain === 'WAIT' && name.startsWith('Wait class: ')) {
      return card_group(family);
    }
    return null;
  }
  /* finding_cards.plsql time_added: the AAS a time-measure row added above
     its prior mean -- DB time / DB CPU (cur - mu) x metric_scale; a wait-class
     row its FOREGROUND delta fg_d (owner decision 2026-11-20). */
  function time_added(domain, name, cur, mu, fg_d) {
    if (domain === 'WAIT') {
      return fg_d;
    }
    if (cur == null || mu == null) {
      return null;
    }
    return (cur - mu) * metric_scale(domain, name);
  }
  /* finding_cards.plsql imp_on: the 0.01 AAS floor on the impact rounded
     like its token (3 decimals); None is below it. */
  function imp_on(imp) {
    return imp != null && ora_round(imp, 3) >= 0.01;
  }
  /* finding_cards.plsql card_tier: tier 1 needs a rise of at least 0.01
     AAS (owner decision 2026-11-20); smaller, none or a fall -> tier 3. */
  function card_tier(group, imp) {
    if (group === 'DBTIME') {
      return 2;
    }
    return imp_on(imp) ? 1 : 3;
  }
  function card_before_imp(g_a, sev_a, z_a, imp_a, g_b, sev_b, z_b, imp_b) {
    const [ta, tb] = [card_tier(g_a, imp_a), card_tier(g_b, imp_b)];
    if (ta !== tb) {
      return ta < tb;
    }
    if (ta === 1 && ora_round(imp_a, 6) !== ora_round(imp_b, 6)) {
      return imp_a > imp_b;
    }
    return card_before(sev_a, z_a, sev_b, z_b);
  }
  function imp_tok(v) {
    return v == null ? '' : to_char_fixed(ora_round(v, 3), 3);
  }
  function imp_txt(v) {
    return '+' + fmt_num(v) + '&nbsp;AAS';
  }
  /* groups: {group: (sev, maxz, imp)} in PL/SQL associative-array key
     order (sorted keys) -> the card order (insertion sort on
     card_before_imp: cards whose time measure rose by at least 0.01 AAS, by
     the AAS added, then DBTIME, then the rest by card_before; then a flagged
     DBTIME card moves up to second place). */
  function card_order(groups) {
    const order = [];
    for (const g of sorted([...groups.keys()])) {
      let j = order.length;
      while (j >= 1 && card_before_imp(g, groups.get(g)[0], groups.get(g)[1], groups.get(g)[2], order[j - 1], groups.get(order[j - 1])[0], groups.get(order[j - 1])[1], groups.get(order[j - 1])[2])) {
        j -= 1;
      }
      order.splice(j, 0, g);
    }
    if (order.slice(2).includes('DBTIME')) {
      order.splice(order.indexOf('DBTIME'), 1);
      order.splice(1, 0, 'DBTIME');
    }
    return order;
  }
  function wg_tok(v) {
    if (v == null) return '';
    if (v === 0) return '0';
    let s = _rnd(v, 6 - ilog10(v));
    if (s.includes('.')) s = s.replace(/\.?0+$/, '');
    return s.startsWith('0.') ? s.slice(1) : s.startsWith('-0.') ? '-' + s.slice(2) : s;
  }
  /* {offset: value} (or a list indexed by offset) -> the 'k:v;k:v'
     LISTAGG string (ORDER BY week_offset, non-null values only). */
  function wg_pairs(vals) {
    if (has(typeof vals === 'number')) {
      vals = new Map(enumerate(iter(vals)).map(([k, v]) => [k, v]));
    }
    return sorted(items(vals)).filter(([k, v]) => v != null).map(([k, v]) => String(k) + ':' + wg_tok(v)).join(';');
  }
  function _wg_vals(vals) {
    if (typeof vals === 'number') {
      return new Map(enumerate(iter(vals)).map(([k, v]) => [k, v]));
    }
    return vals;
  }
  function _wg_start(w, k) {
    return w.target_end - w.step_hours * k * 3600 - w.win_hours * 3600;
  }
  function _wg_end(w, k) {
    return w.target_end - w.step_hours * k * 3600;
  }
  function wg_date(w, k) {
    const s = _wg_start(w, k);
    if (w.step_hours >= 24) {
      return String(day_of(s)) + ' ' + _MON[month_of(s) - 1];
    }
    return strftime(s, '%H:%M');
  }
  function wg_off(w, k) {
    return k === 0 ? 'current' : '&minus;' + w.offset_labels[k - 1];
  }
  function wg_title(w, k) {
    const [s, e] = [_wg_start(w, k), _wg_end(w, k)];
    return _DY[weekday(s)] + ' ' + strftime(s, '%d') + ' ' + _MON[month_of(s) - 1] + ', ' + strftime(s, '%H:%M') + '&ndash;' + strftime(e, '%H:%M');
  }
  function wg_keep(w, k) {
    /* GREATEST(4, CEIL((N + 1) / 12)) */
    const n = Math.max(4, -Math.floor(-(w.weeks_back + 1) / 12));
    return k === 0 || mod(w.weeks_back - k, n) === 0 ? ' keep' : '';
  }
  function wg_attr(w) {
    return ' data-wg' + (w.weeks_back > 30 ? ' data-many' : '') + ' style="--np:' + String(w.weeks_back) + '"';
  }
  function wg_csv(w, vals, scale = 1) {
    const v = _wg_vals(vals);
    return range(w.weeks_back, -1, -1).map((k) => wg_tok(_mul(v.get(k) ?? null, scale))).join(',');
  }
  function wg_flags(bare = true) {
    if (bare) {
      return '<div class="r fr t2" aria-hidden="true"><div class="flags"></div></div>';
    }
    return '<div class="r fr"><div class="l"></div><div class="flags" aria-label="Release and patch markers"></div><div class="g"></div></div>';
  }
  function wg_dates(w, bare = true) {
    let out = '<div class="r dr" aria-hidden="true">';
    if (!bare) {
      out += '<div class="l"></div>';
    }
    for (let k = w.weeks_back; k > -1; k--) {
      out += '<div class="h' + (k === 0 ? ' cur' : '') + wg_keep(w, k) + '" data-w="' + String(k) + '"><span class="hd">' + wg_date(w, k) + '</span>' + (bare ? '' : '<span class="ho">' + wg_off(w, k) + '</span>') + '</div>';
    }
    if (!bare) {
      out += '<div class="g"></div>';
    }
    return out + '</div>';
  }
  /* Twin of a run of sql/lib/wingrid.plsql wg_buf() calls plus the final
     PUT_LINE: the pieces in order, a new output line whenever the buffer
     plus the next piece would pass 32000 bytes. */
  function wg_lines(parts) {
    let [lines, buf] = [[], ''];
    for (let p of parts) {
      p = p || '';
      if (blen(buf) + blen(p) > 32000) {
        lines.push(buf);
        buf = p;
      } else {
        buf += p;
      }
    }
    lines.push(buf);
    return lines.join('\n');
  }
  function wg_ruler_put(w, pre, corner, gh, btn = 'N', post = null) {
    const tag = btn === 'Y' ? 'button' : 'div';
    const parts = [pre, '<div class="ruler"><div class="rin" role="row"><div class="corner" role="columnheader">' + corner + '</div><div class="flags" aria-label="Release and patch markers"></div>'];
    for (let k = w.weeks_back; k > -1; k--) {
      parts.push('<' + tag + ' class="h' + (k === 0 ? ' cur' : '') + wg_keep(w, k) + '"' + (btn === 'Y' ? ' type="button" aria-pressed="false"' : '') + ' data-w="' + String(k) + '" role="columnheader" title="' + wg_title(w, k) + (btn === 'Y' ? (k > 0 ? '. Click to pin as the comparison target' : '. The Current window') : '') + '">' + '<span class="hd">' + wg_date(w, k) + '</span>' + '<span class="ho">' + wg_off(w, k) + '</span></' + tag + '>');
    }
    parts.push('<div class="gh" role="columnheader">' + gh + '</div></div></div>');
    parts.push(post);
    return wg_lines(parts);
  }
  function wg_bars(w, vals, scale, mu, sd, sev, lab = '', gut = '', rid = null, cls = null, fmt = null) {
    const v = _wg_vals(vals);
    let out = '<div class="r bars' + (has(cls) ? ' ' + cls : '') + '"' + (rid ? ' id="' + rid + '"' : '') + ' data-v="' + wg_csv(w, v, scale) + '"' + ' data-mu="' + wg_tok(_mul(mu, scale)) + '"' + ' data-sd="' + wg_tok(_mul(sd, scale)) + '"' + ' data-sev="' + (sev || '') + '" role="row">' + (lab || '');
    for (let k = w.weeks_back; k > -1; k--) {
      const x = _mul(v.get(k) ?? null, scale);
      out += '<div class="c' + (k === 0 ? ' cur' : '') + '" data-w="' + String(k) + '">' + (x == null ? '<span class="v nil" aria-label="no value">&ndash;</span>' : '<span class="v">' + (fmt === 'dur' ? fmt_dur(x, 'Y') : fmt_num(x)) + '</span>') + '</div>';
    }
    return out + (gut || '') + '</div>';
  }
  function tl_open(lane) {
    return '<template class="tl-src" data-lane="lane-' + lane + '">';
  }
  function tl_close() {
    return '</template><script>if(window.AWR_TL)AWR_TL.take();</script>';
  }
  /* Token k (1-based) of a comma list; '' / 'null' / missing -> None. */
  function tl_nth(csv, k) {
    if (csv == null) {
      return null;
    }
    const parts = csv.split(',');
    if (k < 1 || k > parts.length) {
      return null;
    }
    const t = parts[k - 1];
    return ['', 'null'].includes(t) ? null : t;
  }
  function tl_csv(w, csv, asc = 'N', div = 1) {
    const out = [];
    for (let k = w.weeks_back; k > -1; k--) {
      const t = tl_nth(csv, asc === 'Y' ? k + 1 : w.weeks_back - k + 1);
      out.push(t == null ? '' : wg_tok(Number(t) / div));
    }
    return out.join(',');
  }
  function tl_val(w, csv, off) {
    const t = tl_nth(csv, w.weeks_back - off + 1);
    return t == null ? null : Number(t);
  }
  function tl_mu(w, csv) {
    let vals = range(1, w.weeks_back + 1).map((k) => tl_val(w, csv, k));
    vals = vals.filter((v) => v != null);
    return vals.length > 0 ? sum(vals) / vals.length : null;
  }
  /* the oldest window with a value, only when an OLDER window was valid
     (a skipped window is unknown, never "absent"); twin of the SQL, whose
     caller passes the validity string built from windows_rollup */
  function tl_first(w, csv) {
    const first = range(w.weeks_back, -1, -1).find((k) => tl_val(w, csv, k) != null) ?? null;
    if (first == null) {
      return null;
    }
    const valid = new Set(w.windows.filter((win) => win.valid).map((win) => win.week_offset));
    if (range(first + 1, w.weeks_back + 1).some((k) => valid.has(k))) {
      return first;
    }
    return null;
  }
  function tl_lab(nm, sub = null, ttl = null, wc = null) {
    return '<div class="l" role="rowheader"' + (ttl ? ' title="' + ttl + '"' : '') + '>' + '<span class="nm">' + (wc ? '<i class="sw" data-wc="' + esc(wc) + '" aria-hidden="true"></i>' : '') + nm + '</span>' + (sub ? '<span class="sub">' + sub + '</span>' : '') + '</div>';
  }
  function tl_gut(cur, mu, sd, bucket, note = null, twin = 'N') {
    const z = band_z(cur, mu, sd);
    let zpart = '';
    if (note) {
      zpart = note;
    } else if (z != null && (-4 <= z && z <= 8) && !['flat baseline', 'insufficient history', 'n/a'].includes(bucket || 'x')) {
      zpart = '<span class="z">z ' + band_ztxt(z) + '</span>';
    }
    return '<div class="g" role="cell"><div class="gl1">' + delta_span(cur, mu, bucket).replace('class="d ', 'class="d d1 ') + zpart + '</div>' + band_span(z, bucket, 'sm', twin) + '</div>';
  }
  function tl_gutp(cur, mu, note) {
    return '<div class="g" role="cell" title="Ranked, not scored"><div class="gl1">' + delta_span(cur, mu, null, 'Y').replace('class="d ', 'class="d d1 ') + '</div><div class="gx">' + note + '</div></div>';
  }
  function tl_bars(w, csv, mu, sd, sev, lab, gut, rid, cls = null, name = null, unit = null, gw = null, gl = null, after = null) {
    const cur = tl_val(w, csv, 0);
    let out = '<div class="r bars' + (cls ? ' ' + cls : '') + '"' + ' id="' + rid + '" data-v="' + csv + '"' + ' data-mu="' + wg_tok(mu) + '" data-sd="' + wg_tok(sd) + '"' + ' data-sev="' + (sev || '') + '"' + (name ? ' data-name="' + name + '"' : '') + (unit ? ' data-unit="' + unit + '"' : '') + (after ? ' data-after="' + after + '"' : '') + ' role="row">' + lab;
    for (let k = w.weeks_back; k > -1; k--) {
      out += '<div class="c' + (k === 0 ? ' cur' : '') + '" data-w="' + String(k) + '">';
      if (k === 0) {
        out += cur == null ? '<span class="v nil" aria-label="no value">&ndash;</span>' : '<span class="v">' + fmt_num(cur) + '</span>';
      }
      if (gw != null && k === gw) {
        out += gl || '';
      }
      out += '</div>';
    }
    return out + gut + '</div>';
  }
  const CONF_MOD = TABLES.conf_mod, CONF_LARGE = TABLES.conf_large;
  /* conf_mod(): percent of unchanged metrics with |z| > 2 (n 3..60, more
     than 60 reads the n = 60 row, fewer than 3 or None gives None). */
  function conf_mod(n) {
    if (n == null || n < 3) {
      return null;
    }
    return CONF_MOD[Math.min(Math.trunc(n), 60)];
  }
  /* conf_large(): the same for |z| > 3. */
  function conf_large(n) {
    if (n == null || n < 3) {
      return null;
    }
    return CONF_LARGE[Math.min(Math.trunc(n), 60)];
  }
  function conf_pct_txt(p) { return p == null ? null : p >= 10 ? _rnd(p, 0) : p >= 1 ? _rnd(p, 1) : _rnd(p, 2); }
  function conf_every(p) {
    if (p == null || p <= 0) return null;
    const k = 100 / p;
    return '1 in ' + Number(_rnd(k, k >= 100 ? -1 : 0));
  }
  /* conf_title(): the title text of a card's "n = 4" qualifier. */
  function conf_title(n) {
    if (conf_mod(n) == null) {
      return null;
    }
    return 'Scored against ' + String(Math.trunc(n)) + ' prior windows. A metric that did not change still lands outside +/-2 sigma about ' + conf_pct_txt(conf_mod(n)) + '% of the time (' + conf_every(conf_mod(n)) + ') and outside +/-3 sigma about ' + conf_pct_txt(conf_large(n)) + '% (' + conf_every(conf_large(n)) + '), before the size floors.' + (n > 60 ? ' (Rates shown for 60 windows.)' : '');
  }
  /* conf_verdict(): the verdict's "Thin baseline" li for 3 to 5 valid
     prior windows, else None. */
  function conf_verdict(n) {
    if (n == null || n < 3 || n > 5) {
      return null;
    }
    return '<li class="hn-conf" data-n="' + String(Math.trunc(n)) + '"><span class="hw"><b class="hl">Thin baseline:</b> ' + String(Math.trunc(n)) + ' prior windows. With so few, a metric that did not really change still lands outside &plusmn;2&sigma; about 1 time in ' + String(Math.trunc(ora_round(100 / conf_mod(n)))) + ' and outside &plusmn;3&sigma; about 1 in ' + String(Math.trunc(ora_round(100 / conf_large(n)))) + ' (before the size floors). Read a lone moderate finding as a hint; more windows (weeks_back) tighten this. <a class="go" href="#about">How scoring works&nbsp;&rarr;</a></span></li>';
  }
  return { _rnd, ora_round, _group, to_char_fixed, to_char_trim, num6, num6_or_null, to_char_int, fmt_num, fmt_num_title, fmt_int, fmt_dur, TIME_MODEL_LOAD, load_total, mean_sd, z_and_pct, bucket_of, BUCKET_CLS, bucket_cls, sigma_flag, z_txt, pct_txt, SIG_BADGE, IMM_BADGE, IMM_BADGE_07, score_cells, band_z, band_ztxt, band_sev, _BAND_LAB, band_span, delta_span, lib_ls, json_num, lib_news, range_txt, BAND_HEAD, band_head, band_cells, _POLICY, HINT_TEXT, HINT_SQL, hint_fill, hint_block, metric_policy, policy_bucket, finding_family, is_canonical, higher_is_worse, esc, json_escape, _ESS, anchor_id, file_anchor, param_anchor, anchor_uniq, finding_anchor, is_essential, _ORA_SCHEMAS, is_oracle_schema, _DY, _DAY, _MON, ts_min, ts_sec, ts_dy_min, mon_dd, mon_dd_hm, dy, day_name, hh24, csv_num6, card_group, _CARD_PRIMARY, card_primary, card_label, card_id, _METRIC_LABEL, metric_label, metric_unit, metric_scale, _mul, fv_num, fv_unit, fv, fv_range, nbu, time_split, move_txt, ent, sev_rank, lead_better, card_before, impact_group, time_added, imp_on, card_tier, card_before_imp, imp_tok, imp_txt, card_order, wg_tok, wg_pairs, _wg_vals, _wg_start, _wg_end, wg_date, wg_off, wg_title, wg_keep, wg_attr, wg_csv, wg_flags, wg_dates, wg_lines, wg_ruler_put, wg_bars, tl_open, tl_close, tl_nth, tl_csv, tl_val, tl_mu, tl_first, tl_lab, tl_gut, tl_gutp, tl_bars, CONF_MOD, CONF_LARGE, conf_mod, conf_large, conf_pct_txt, conf_every, conf_title, conf_verdict };
})();
const HL = mods.helpers;
