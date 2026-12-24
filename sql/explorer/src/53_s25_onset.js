/* sql/25_onset.sql + sql/lib/onset_cte.sql (Trend breaks): every snapshot
interval of the span against its seasonal normal, with a one-sided CUSUM in
each direction that dates the change. */
mods.s25_onset = (function () {
  const { ilog10 } = MD;
  /* on_targets + the section's labels: (stat, ord, scale, name, short, unit) */
  const TARGETS = [['DB time', 1, 0.01, 'DB time', 'DB time', 'avg active sessions'], ['DB CPU', 2, 0.01, 'DB CPU', 'DB CPU', 'avg CPUs busy'], ['user calls', 3, 1, 'User calls', 'user calls', 'calls/s'], ['execute count', 4, 1, 'Executions', 'executions', 'executions/s'], ['session logical reads', 5, 1, 'Logical reads', 'logical reads', 'blocks/s'], ['physical reads', 6, 1, 'Physical reads', 'physical reads', 'blocks/s'], ['redo size', 7, 1, 'Redo', 'redo', 'bytes/s']];
  const [K, HH, CLIP, MAXPTS] = [0.5, 5, 3, 3000];
  const NMET = TARGETS.length;
  const MK = '<span class="onset-mk"></span>';
  const H2 = '<h2>Trend breaks<small class="h2sub">When the shift started: every snapshot interval of the span against its seasonal normal, dated by a CUSUM change-point test</small></h2>';
  const _DY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const _MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /* 'Dy fmDD Mon fmHH24:MI' */
  function _dt(d) {
    return '' + _DY[weekday(d)] + ' ' + day_of(d) + ' ' + _MON[month_of(d) - 1] + ' ' + fx(d, '%H:%M');
  }
  /* 'fmDD Mon fmHH24:MI' */
  function _ds(d) {
    return '' + day_of(d) + ' ' + _MON[month_of(d) - 1] + ' ' + fx(d, '%H:%M');
  }
  function _hm(d) {
    return '' + fx(d, '%H:%M');
  }
  function _dur(p_min) {
    if (p_min < 60) {
      return String(Math.trunc(HL.ora_round(p_min, 0))) + ' min';
    }
    if (p_min < 2880) {
      let v = HL.to_char_fixed(p_min / 60, p_min < 600 ? 1 : 0);
      if (!v.includes('.')) {
        v += '.0';
      }
      return rstrip(rstrip(v, '0'), '.') + ' h';
    }
    return String(Math.trunc(HL.ora_round(p_min / 1440, 0))) + ' days';
  }
  function _tok(p, d) {
    if (p == null) {
      return '';
    }
    if (d <= 0) {
      return HL.to_char_fixed(p, 0);
    }
    return HL.to_char_trim(HL.ora_round(p, d), d);
  }
  /* Oracle PERCENTILE_CONT(p) WITHIN GROUP (ORDER BY v). */
  function _pct(vals, p) {
    const s = sorted(vals);
    const rn = 1 + p * (s.length - 1);
    const [lo, hi] = [Math.floor(rn), Math.ceil(rn)];
    if (lo === hi) {
      return at(s, lo - 1);
    }
    return (hi - rn) * s[lo - 1] + (rn - lo) * s[hi - 1];
  }
  function _median(vals) {
    const s = sorted(vals);
    const n = s.length;
    if (n < 1) {
      return null;
    }
    if (mod(n, 2)) {
      return s[Math.floor((n + 1) / 2) - 1];
    }
    return (s[Math.floor(n / 2) - 1] + s[Math.floor(n / 2)]) / 2;
  }
  function _glyph(d) {
    return d > 0 ? '&#9650;' : '&#9660;';
  }
  function _dir(d) {
    return d > 0 ? 'up' : 'down';
  }
  /* cusum_scan: the two-sided CUSUM against the current level, a step
     per crossing (onset, detected, dir, old, new), restarting at the new
     level.  Returns (cc, steps); cc[i] = S+ or -S- (None = no residual). */
  function _cusum_scan(zc, nb) {
    let dl, lm, lp, sm, sp;
    sp = sm = dl = 0;
    lp = lm = -1;
    const [cc, steps] = [new Map(), []];
    for (let i = 0; i < nb; i++) {
      cc.set(i, null);
      if (!zc.has(i)) {
        continue;
      }
      const r = zc.get(i) - dl;
      sp = Math.max(0, sp + r - K);
      sm = Math.max(0, sm - r - K);
      cc.set(i, sp >= sm ? sp : -sm);
      if (sp === 0) {
        lp = i;
      }
      if (sm === 0) {
        lm = i;
      }
      if (sp > HH || sm > HH) {
        let a = (sp > HH ? lp : lm) + 1;
        while (a < i && !zc.has(a)) {
          a += 1;
        }
        const d = sp > HH ? 1 : -1;
        const med = _median(range(a, i + 1).filter((j) => zc.has(j)).map((j) => zc.get(j)));
        const new_ = d > 0 ? Math.max(med, dl + K) : Math.min(med, dl - K);
        steps.push([a, i, d, dl, new_]);
        dl = new_;
        sp = sm = 0;
        lp = lm = i;
      }
    }
    return [cc, steps];
  }
  function _sgn(v) {
    return (v > 0) - (v < 0);
  }
  function emit(w) {
    let L, _, a, cc, d, e, i, lev, ls, m, name, o, old, phase_txt, r, rows, scale, sent, sh, short, st, stat, steps, unit;
    const out = [];
    const put = (x) => out.push(x);
    put('<!-- AWR-SECTION: 25_onset BEGIN -->');
    const t1 = w.target_end;
    const t0 = t1 - (w.weeks_back * w.step_hours + w.win_hours) * 3600;
    const tc = t1 - w.win_hours * 3600;
    /* on_pairs (hourly grid; the restart drops the pair across it) */
    const pairs = w.pairs(t0 - 7200, t1 + 300).filter((p) => p.end > t0 && p.beg < t1);
    if (pairs.length === 0) {
      put('<section id="onset" class="vw in-s in-t in-a lib" style="--os:15">' + H2);
      put('<p class="note">No usable snapshot pairs between ' + HL.ts_min(t0) + ' and ' + HL.ts_min(t1) + ' (restarts, or no AWR history), so there is no series to date a change on.</p>');
      put(HL.lib_ls('onset', 'no snapshot pairs in the span'));
      put(chrome.lib_script('js_onset.plsql'));
      put('</section>');
      put('<!-- AWR-SECTION: 25_onset END -->');
      return iter(out).join('\n');
    }
    const ival = _median(pairs.map((p) => p.span));
    const first = Math.max(t0, min_by(pairs.map((p) => p.beg)));
    let bmin = Math.max(1, Math.trunc(HL.ora_round(ival / 60, 0)));
    const span_min = (t1 - first) / 60;
    const mm = Math.ceil(span_min / bmin / MAXPTS);
    if (mm > 1) {
      const mx = bmin * mm;
      bmin = ([30, 60, 120, 180, 360, 720].find((c) => mx <= c) ?? null) || 1440 * Math.ceil(mx / 1440);
    }
    const nb = Math.max(1, Math.ceil(span_min / bmin - 1e-06));
    const eff_d = nb * bmin / 1440;
    let mode = eff_d >= 21 ? 'W' : eff_d >= 3 ? 'D' : 'F';
    const mode0 = mode;
    function b_start(i) {
      return t1 - (nb - i) * bmin * 60;
    }
    function b_end(i) {
      return t1 - (nb - i - 1) * bmin * 60;
    }
    /* on_pts, (stat, ord, b, v, tm): the rate of a point is the average of the
       pairs inside it, weighted by the seconds they share; the instances add up */
    const pts = [], bs = bmin * 60;
    for ([stat, o, scale] of TARGETS) {
      const by = new Map();
      for (const p of pairs) {
        const d = p.span <= 1.9 * ival ? w.step(stat, p) : NaN;
        if (Number.isNaN(d)) {
          continue;
        }
        const lo = Math.floor((t1 - p.end) / bs), hi = Math.min(Math.ceil((t1 - p.beg) / bs) - 1, lo + 3);
        for (let b = Math.max(lo, 0); b <= hi && b < nb; b++) {
          const ov = Math.min(p.end, t1 - b * bs) - Math.max(p.beg, t1 - (b + 1) * bs);
          if (ov > 0) {
            const a = setdefault(setdefault(by, b, new Map()), p.inst, [0, 0]);
            a[0] += Math.max(d, 0) / p.span * ov;
            a[1] += ov;
          }
        }
      }
      for (const [b, m] of sorted(by, ([b]) => -b)) {
        const a = [...m.values()];
        if (max_by(a.map((x) => x[1])) >= 0.5 * bs) {
          pts.push([stat, o, b, sum(a.map((x) => x[0] / x[1])) * scale, t1 - (b + 0.5) * bs]);
        }
      }
    }
    while (true) {
      function phase(tm) {
        if (mode === 'W') {
          return weekday(tm) * 24 + hour_of(tm);
        }
        if (mode === 'D') {
          return hour_of(tm);
        }
        return 0;
      }
      function period(tm) {
        if (mode === 'W') {
          return trunc_day(tm - weekday(tm) * 86400);
        }
        if (mode === 'D') {
          return trunc_day(tm);
        }
        return null;
      }
      const ph = pts.map(([stat, o, b, v, tm]) => [stat, o, b, v, phase(tm), period(tm), tm < tc ? 'Y' : 'N']);
      const groups = new TMap();
      for (r of ph) {
        setdefault(groups, [r[0], r[4]], []).push(r);
      }
      const norm = new TMap();
      for (const key of new TSet(ph.map((r) => [r[0], r[4], r[5]]))) {
        const q = groups.get([key[0], key[1]]).filter((r) => mode === 'F' && r[6] === 'Y' || mode !== 'F' && r[5] !== key[2]);
        if (q.length === 0) {
          continue;
        }
        const vals = q.map((r) => r[3]);
        norm.set(key, [_median(vals), _pct(vals, 0.25), _pct(vals, 0.75), vals.length, new Set(q.filter((r) => r[5] != null).map((r) => r[5])).size]);
      }
      rows = [];
      for (r of sorted(ph, (r) => [r[1], -r[2]])) {
        const n = norm.get([r[0], r[4], r[5]]) ?? null;
        const [med, q1, q3, cnt, np_] = n != null ? n : [null, null, null, 0, 0];
        rows.push({ ord: r[1], b: r[2], v: r[3], med: med, q1: q1, q3: q3, n: cnt, np: np_ });
      }
      let judged = 0;
      for (r of rows) {
        if (r.med != null && (mode === 'F' && at(r, 'n') >= 8 || mode !== 'F' && r.n >= 3 && r.np >= 2)) {
          judged += 1;
        } else {
          put_at(r, 'med', null);
        }
      }
      if (mode === 'F' || judged * 2 >= rows.length) {
        break;
      }
      mode = mode === 'W' ? 'D' : 'F';
    }
    const by_ord = new Map();
    for (r of rows) {
      setdefault(by_ord, r.ord, []).push(r);
    }
    const floors = new Map(TARGETS.map(([stat, o, scale]) => [o, (HL.metric_policy('LOAD', stat)[4] || 0) * scale]));
    function arrays(o) {
      const [x, md, sp, zc] = [new Map(), new Map(), new Map(), new Map()];
      for (const r of (by_ord.get(o) ?? [])) {
        const i = nb - 1 - r.b;
        x.set(i, r.v);
        if (r.med != null) {
          md.set(i, r.med);
          sp.set(i, Math.max(r.q3 != null ? (r.q3 - r.q1) / 1.349 : 0, 0.02 * Math.abs(r.med), floors.get(o)));
          if (sp.get(i) > 0) {
            zc.set(i, Math.max(-CLIP, Math.min(CLIP, (x.get(i) - md.get(i)) / sp.get(i))));
          }
        }
      }
      return [x, md, sp, zc];
    }
    const M = new Map();
    let nopen = 0;
    for ([stat, o, scale, name, short, unit] of TARGETS) {
      const [x, md, sp, zc] = arrays(o);
      r = { x: x, md: md, sp: sp, zc: zc, valn: x.size, jn: zc.size, thin: x.size - zc.size, first: zc.size > 0 ? min_by([...zc.keys()]) : null, odir: null, cdir: null, bef: null, aft: null };
      const vmx = max_by([...x.values()].map((v) => Math.abs(v)).concat([0]));
      r.dec = vmx <= 0 ? 0 : Math.max(0, Math.min(6, 3 - ilog10(vmx)));
      M.set(o, r);
      if (r.jn < 8) {
        put_at(r, 'st', 'thin');
        continue;
      }
      const cz = range(nb).filter((i) => zc.has(i) && b_start(i) + bmin / 2 * 60 >= tc).map((i) => zc.get(i));
      const curz = _median(cz);
      r.st = 'none';
      [cc, steps] = _cusum_scan(zc, nb);
      r.cc = cc;
      r.steps = steps;
      let [rs, rsg, rmax, rlast] = [null, 0, 0, null];
      for ([a, i, d, old, lev] of steps) {
        if (rs != null && (Math.abs(lev) <= K || _sgn(lev) !== rsg)) {
          Object.assign(r, { cdir: rsg, con: rs, cend: a - 1, clev: rmax });
          rs = null;
        }
        if (Math.abs(lev) > K) {
          if (rs == null) {
            [rs, rsg, rmax] = [a, _sgn(lev), 0];
          }
          rmax = Math.max(rmax, Math.abs(lev));
          if (rsg * lev > rsg * old) {
            rlast = a;
          }
        }
      }
      if (rs != null) {
        if (curz != null && rsg * curz > K) {
          Object.assign(r, { odir: rsg, oon: rlast, obase: rs, olev: steps.at(-1)[4] });
        } else {
          e = rs;
          for (i = rs; i < nb; i++) {
            if (isin(i, zc) && rsg * at(zc, i) > K) {
              e = i;
            }
          }
          Object.assign(r, { cdir: rsg, con: rs, cend: e, clev: rmax });
        }
      }
      function med_x(a, b) {
        const v = range(Math.max(a, 0), Math.min(b, nb - 1) + 1).filter((i) => x.has(i)).map((i) => x.get(i));
        return v.length >= 2 ? _median(v) : null;
      }
      if (r.odir != null) {
        r.st = 'open';
        nopen += 1;
        r.aft = med_x(r.oon, nb - 1);
        r.bef = med_x(r.oon - (nb - r.oon), r.oon - 1);
      } else if (at(r, 'cdir') != null) {
        put_at(r, 'st', 'closed');
        put_at(r, 'aft', med_x(at(r, 'con'), at(r, 'cend')));
        put_at(r, 'bef', med_x(at(r, 'con') - (at(r, 'cend') - at(r, 'con') + 1), at(r, 'con') - 1));
      }
    }
    const names = new Map(TARGETS.map(([, o, , name, short, unit]) => [o, [name, short, unit]]));
    let lead = null;
    for (o = 1; o <= NMET; o++) {
      if (M.get(o).st === 'open' && (lead == null || lead !== 1 && at(at(M, o), 'oon') < at(at(M, lead), 'oon'))) {
        lead = o;
      }
    }
    if (lead == null) {
      for (o = 1; o <= NMET; o++) {
        if (at(at(M, o), 'st') === 'closed' && (lead == null || at(at(M, o), 'cend') > at(at(M, lead), 'cend'))) {
          lead = o;
        }
      }
    }
    const nthin = [...M.keys()].filter((o) => M.get(o).st === 'thin').length;
    if (nthin === NMET) {
      sent = 'too few points to judge an onset: no metric has 8 points with a normal (the span holds ' + nb + ' snapshot interval' + (nb === 1 ? '' : 's') + ')';
      ls = 'too few points to date a change';
    } else if (nopen > 0) {
      L = M.get(lead);
      sh = names.get(lead)[1];
      if (L.oon === L.first) {
        sent = '<b>' + sh + '</b> was already ' + _dir(at(L, 'odir')) + ' at the first point of the span (' + _dt(b_start(at(L, 'oon'))) + ') and still is: the shift began before what this span can see';
      } else if (b_start(L.oon) >= tc) {
        sent = '<b>' + sh + '</b> shifted ' + _dir(at(L, 'odir')) + ' from ' + _hm(b_start(at(L, 'oon'))) + MK + ', inside the Current window';
      } else {
        sent = '<b>' + sh + '</b> shifted ' + _dir(L.odir) + ' from ' + _dt(b_start(L.oon)) + MK + ', about ' + _dur((tc - b_start(L.oon)) / 60) + ' before the Current window; sustained since';
      }
      ls = sent.replaceAll(MK, '');
      if (L.obase < L.oon) {
        sent += ', on top of an earlier shift ' + _dir(L.odir) + ' from ' + (L.obase === L.first ? 'the start of the span, ' : '') + _dt(b_start(L.obase));
      }
      if (mode === 'F') {
        sent += ' (against a flat baseline, so a daily rhythm can read as a shift)';
      }
      if (nopen > 1) {
        const buf = range(1, NMET + 1).filter((o) => M.get(o).st === 'open' && o !== lead).map((o) => '' + names.get(o)[1] + ' ' + _glyph(M.get(o).odir)).join(', ');
        sent += '. Also open (onsets in the table): ' + buf;
        ls += ' (+' + (nopen - 1) + ' more)';
      }
    } else {
      sent = 'no open shift: the Current window is not part of a sustained change';
      ls = 'no open shift';
      if (lead != null) {
        L = at(M, lead);
        sh = at(names, lead)[1];
        [a, e] = [b_start(at(L, 'con')), b_end(at(L, 'cend'))];
        sent += '. The most recent excursion: ' + sh + ' ' + _dir(at(L, 'cdir')) + ' from ' + (at(L, 'con') === at(L, 'first') ? 'the start of the span, ' : '') + _dt(a) + MK + ' to ' + (trunc_day(e) === trunc_day(a) ? _hm(e) : _dt(e));
        ls += '; last: ' + sh + ' ' + _dir(at(L, 'cdir')) + ' ' + _dt(a);
      }
    }
    if (mode === 'W') {
      phase_txt = 'Normal = the median of the same hour of the week in the other weeks of the span';
    } else if (mode === 'D') {
      phase_txt = 'Normal = the median of the same hour of the day on the other days of the span' + (mode0 === 'W' ? ' (the same hour of the week: fewer than half the points had 3 same-hour points from 2 other weeks)' : '');
    } else {
      phase_txt = 'Normal = the median of every point before the Current window (a flat baseline: ' + (mode0 === 'F' ? 'the span, ' + _dur(eff_d * 1440) + ', is too short for a seasonal normal, which needs 3 days' : 'fewer than half the points had 3 same-hour points from 2 other ' + (mode0 === 'W' ? 'weeks' : 'days')) + ')';
    }
    phase_txt += '; band = normal &plusmn; 2 spreads, spread = interquartile range / 1.349, at least 2% of the median and the metric\'s materiality floor. One point per ' + _dur(bmin) + '.';
    let phs = ({ W: 'Normal = same hour of the week, other weeks', D: 'Normal = same hour of the day, other days' + (mode0 === 'W' ? ' (too few same-hour weeks)' : '') }[mode] ?? null) || 'Normal = flat baseline before the Current window (no seasonal normal: ' + (mode0 === 'F' ? 'span under 3 days' : 'too little same-hour history') + ')';
    phs += '; band &plusmn; 2 spreads; one point per ' + _dur(bmin) + '.';
    put('<section id="onset" class="vw in-s in-t in-a lib' + (nopen > 0 ? ' lopen' : '') + '" style="--os:15">' + H2);
    let html = '<div class="onset-viz" hidden><div class="onset-pick" role="tablist" aria-label="Trend breaks metric">';
    for (o = 1; o <= NMET; o++) {
      r = M.get(o);
      if (r.st === 'open') {
        st = '<i class="onset-d crit" aria-hidden="true"></i>' + _glyph(r.odir) + ' open since ' + _ds(b_start(r.oon));
      } else if (at(r, 'st') === 'closed') {
        st = '<i class="onset-d warn" aria-hidden="true"></i>' + _glyph(at(r, 'cdir')) + ' closed, ended ' + _ds(b_end(at(r, 'cend')));
      } else if (at(r, 'st') === 'none') {
        st = '<i class="onset-d ok" aria-hidden="true"></i>no shift';
      } else {
        st = '<i class="onset-d" aria-hidden="true"></i>too little history';
      }
      html += '<button type="button" class="onset-b" role="tab" id="onset-b' + (o - 1) + '" data-i="' + (o - 1) + '" aria-controls="onset-plot" aria-selected="' + (o === (lead || 1) ? 'true" tabindex="0"' : 'false" tabindex="-1"') + '><span class="onset-bn">' + names.get(o)[0] + '</span><span class="onset-bs">' + st + '</span></button>';
    }
    put(html + '</div>');
    put('<div class="onset-lg" aria-hidden="true"><span><i class="onset-k k-ln"></i>observed</span><span><i class="onset-k k-md"></i>normal</span><span><i class="onset-k k-bd"></i>normal range</span><span><i class="onset-k k-lv"></i>step found by the scan</span><span><i class="onset-k k-cw"></i>Current window</span><span><i class="onset-k k-pw"></i>compared windows</span><span><i class="onset-k k-mk"></i>release marker</span><span><i class="onset-k k-on"></i>detected onset</span><span><i class="onset-k k-cu"></i>CUSUM, upward</span><span><i class="onset-k k-cd"></i>CUSUM, downward</span></div>');
    put('<div class="onset-plot" id="onset-plot" role="tabpanel" tabindex="0" aria-label="The picked metric over the span"></div>');
    put('<p class="onset-cap">' + phs + ' CUSUM strip in spreads against the current level: residuals clipped to &plusmn;3, slack 0.5, a step counts past 5 and restarts it. Arrow keys move the cursor.</p></div>');
    put('<p class="onset-rd"><b>Reads as:</b> <span class="onset-s">' + sent + '</span>.</p>');
    if (nthin < NMET) {
      put('<table class="onset-tbl" data-nocount><thead><tr><th>Metric</th><th>Status</th><th>Started</th><th>Ended</th><th class="num">Before</th><th class="num">After</th><th class="num">Lasted</th><th class="num">Level shift</th><th class="num">Points judged</th></tr></thead><tbody>');
      for (o = 1; o <= NMET; o++) {
        r = M.get(o);
        let h = '<tr data-i="' + (o - 1) + '"><td>' + names.get(o)[0] + ' <small>' + names.get(o)[2] + '</small></td>';
        if (r.st === 'open') {
          h += '<td><i class="onset-d crit" aria-hidden="true"></i>' + _glyph(r.odir) + ' open, ' + _dir(r.odir) + '</td>' + '<td>' + (r.oon === r.first ? 'at or before ' : '') + _dt(b_start(r.oon)) + (r.obase < r.oon ? '<br><small>on top of a shift from ' + _dt(b_start(r.obase)) + '</small>' : '') + '</td><td>still open</td>' + '<td class="num">' + HL.fmt_num(r.bef) + '</td><td class="num">' + HL.fmt_num(r.aft) + '</td>' + '<td class="num">' + _dur((t1 - b_start(r.oon)) / 60) + '</td>' + '<td class="num">' + HL.to_char_fixed(r.olev, 1, undefined, true) + ' spreads</td>';
        } else if (at(r, 'st') === 'closed') {
          h += '<td><i class="onset-d warn" aria-hidden="true"></i>' + _glyph(at(r, 'cdir')) + ' closed, ' + _dir(at(r, 'cdir')) + '</td>' + '<td>' + (at(r, 'con') === at(r, 'first') ? 'at or before ' : '') + _dt(b_start(at(r, 'con'))) + '</td><td>' + _dt(b_end(at(r, 'cend'))) + '</td>' + '<td class="num">' + HL.fmt_num(at(r, 'bef')) + '</td><td class="num">' + HL.fmt_num(at(r, 'aft')) + '</td>' + '<td class="num">' + _dur((b_end(at(r, 'cend')) - b_start(at(r, 'con'))) / 60) + '</td>' + '<td class="num">' + HL.to_char_fixed(at(r, 'cdir') * at(r, 'clev'), 1, undefined, true) + ' spreads</td>';
        } else {
          h += '<td>' + (at(r, 'st') === 'none' ? '<i class="onset-d ok" aria-hidden="true"></i>no shift' : '<i class="onset-d" aria-hidden="true"></i>too little history') + '</td><td>&mdash;</td><td>&mdash;</td><td class="num">&mdash;</td><td class="num">&mdash;</td><td class="num">&mdash;</td><td class="num">&mdash;</td>';
        }
        put(h + '<td class="num">' + HL.fmt_int(r.jn) + ' of ' + HL.fmt_int(r.valn) + '</td></tr>');
      }
      put('</tbody></table>');
    }
    const tthin = sum([...M.keys()].map((o) => M.get(o).thin));
    const tval = sum([...M.keys()].map((o) => M.get(o).valn));
    put('<p class="note onset-note">' + phase_txt + ' ' + (tthin === 0 ? 'Every point with a value had enough history to judge.' : HL.fmt_int(tthin) + ' of ' + HL.fmt_int(tval) + ' points (all metrics) had too little history to judge (' + (mode === 'F' ? 'fewer than 8 baseline points' : 'fewer than 3 same-hour points from 2 other ' + (mode === 'W' ? 'weeks' : 'days')) + '); the CUSUM holds across them and across gaps.') + ' Before / After = median level in as many points before the onset as the shift lasted, and since; Level shift = the level the change-point scan settled on, in spreads from the normal.</p>');
    /* the payload */
    let js = '{t1:"' + HL.ts_min(t1) + '",bm:' + bmin + ',nb:' + nb + ',tc:"' + HL.ts_min(tc) + '",mode:"' + mode + '",k:0.5,h:5,lead:' + (lead == null ? 'null' : String(lead - 1)) + ',m:[';
    for (o = 1; o <= NMET; o++) {
      r = M.get(o);
      js += (o > 1 ? ',' : '') + ('{n:"' + names.get(o)[0] + '",u:"' + names.get(o)[2] + '",d:' + r.dec + ',st:"' + r.st + '",on:') + (r.st === 'open' ? '[' + r.oon + ',' + r.obase + ',' + r.odir + ']' : 'null') + ',cl:' + (r.cdir != null ? '[' + r.con + ',' + r.cend + ',' + r.cdir + ']' : 'null') + ',sp:[' + (r.steps ?? []).map(([a, i, d, _o, lev]) => '[' + a + ',' + i + ',' + d + ',' + Math.trunc(HL.ora_round(lev * 10, 0)) + ']').join(',') + ']';
      cc = r.cc ?? new Map();
      const [xs, mds, sps, cs] = [[], [], [], []];
      for (i = 0; i < nb; i++) {
        xs.push(_tok(r.x.get(i) ?? null, r.dec));
        mds.push(_tok(r.md.get(i) ?? null, r.dec));
        sps.push(_tok(r.sp.get(i) ?? null, r.dec + 1));
        const c = cc.get(i) ?? null;
        cs.push(c == null ? '' : String(Math.trunc(HL.ora_round(c * 10, 0))));
      }
      js += ',x:[' + xs.join(',') + '],md:[' + mds.join(',') + '],s:[' + sps.join(',') + '],c:[' + cs.join(',') + ']}';
    }
    js += ']}';
    put('<script>window.AWR_DATA=window.AWR_DATA||{};AWR_DATA.onset=');
    chrome.put_clob_chunked(js).forEach(put);
    put(';</script>');
    put(HL.lib_ls('onset', ls));
    put(chrome.lib_script('js_onset.plsql'));
    put('</section>');
    put('<!-- AWR-SECTION: 25_onset END -->');
    return out.join('\n');
  }
  return { TARGETS, K, HH, CLIP, MAXPTS, NMET, MK, H2, _DY, _MON, _dt, _ds, _hm, _dur, _tok, _pct, _median, _glyph, _dir, _cusum_scan, _sgn, emit };
})();
