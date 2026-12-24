/* sql/22_wait_histogram.sql (Wait latency histograms): the Current window's
biggest waits, bucket by bucket (DBA_HIST_EVENT_HISTOGRAM), against the prior
windows' mean share. */
mods.s22_wait_histogram = (function () {
  const _waits = mods._waits;
  const { q10 } = MD;
  const TAG = '22_wait_histogram';
  const MIN_N = 30;
  const [KMIN, KMAX] = [-10, 40];
  const MU_HTML = '&micro;';
  const MU_JS = '\\' + 'u00b5';
  const _round = (p, dec) => HL._rnd(p, dec);
  function jn(p, dec) {
    if (p == null) return 'null';
    let s = _round(p, dec);
    if (s.includes('.')) s = s.replace(/\.?0+$/, '');
    return s === '-0' || s === '' ? '0' : s;
  }
  function pc(p) {
    if (p == null) {
      return '&mdash;';
    }
    return (_round(p * 100, 1)) + '%';
  }
  function bnd(k, mu) {
    if (k < 0) {
      return String(Math.trunc(_round(1000 * 2 ** k, 0))) + ' ' + mu + 's';
    }
    if (k < 10) {
      return String(2 ** k) + ' ms';
    }
    return String(2 ** (k - 10)) + ' s';
  }
  function brng(k, mu) {
    let [a, b] = [bnd(k - 1, mu), bnd(k, mu)];
    if (k <= KMIN) {
      return 'under ' + b;
    }
    if (a.slice(a.indexOf(' ')) === b.slice(b.indexOf(' '))) {
      a = a.slice(0, a.indexOf(' '));
    }
    return a + '-' + b;
  }
  function fms(p) {
    if (p == null) {
      return '&mdash;';
    }
    if (p >= 1000) {
      return HL.fmt_num(p / 1000) + ' s';
    }
    return HL.fmt_num(p) + ' ms';
  }
  function rx(p) {
    let t;
    if (p >= 10) {
      t = HL.fmt_int(py_round(p));
    } else if (p >= 1) {
      t = _round(p, 1);
    } else {
      t = _round(p, 2);
    }
    return t + 'x';
  }
  function mid(k) {
    return (k <= KMIN ? 0.5 : 0.75) * 2 ** Math.min(k, 22);
  }
  /* [event, window] -> bucket exponent -> waits */
  function histograms(w, names) {
    const t = w.T.hist, out = new TMap(), by = WORLD.group(t), want = new Set(names);
    for (const r of w.valid) {
      for (const s of by.get(r.di) || []) {
        const [ev, milli] = t.groups[s.g];
        if (!want.has(ev) || !(milli > 0)) {
          continue;
        }
        let n = 0;
        for (let i = WORLD.after(t.t, s.lo, s.hi, r.b); i < s.hi && t.t[i] <= r.e; i++) {
          n += t.n[i] || 0;
        }
        if (n > 0) {
          const m = setdefault(out, [ev, r.k], new Map()), k = Math.max(KMIN, Math.min(KMAX, Math.round(Math.log2(milli))));
          m.set(k, (m.get(k) ?? 0) + n);
        }
      }
    }
    return out;
  }
  function emit(w) {
    let cls, cp50, cp95, cur_n, cur_t, glyph, head, hi, k, lo, n_chg, n_few, n_nop, n_same, n_vol, np50, np95, reads, s_cc, s_nc, word;
    const out = ['<!-- AWR-SECTION: ' + TAG + ' BEGIN -->'];
    const cap = Math.min(8, w.top_n);
    /* SYSTEM_EVENT, all sessions */
    const deltas = _waits.window_deltas(w, (m) => m.sys_waits);
    const offs = enumerate(deltas).filter(([k, d]) => d != null).map(([k, d]) => k);
    const cur_ok = offs.includes(0);
    const n_prior = offs.filter((k) => k > 0).length;
    /* section 04's Current ranking: RANK by time waited, rnk <= top_n, at most 8 */
    let evs = [];
    if (cur_ok) {
      const cur = new Map([...deltas[0]].filter(([ev, t]) => t[2] > 0).map(([ev, t]) => [ev, t]));
      const rank = new Map([...cur].map(([ev, t]) => [ev, 1 + [...cur.values()].filter((x) => x[2] > t[2]).length]));
      const pick = sorted([...cur.keys()].filter((ev) => rank.get(ev) <= w.top_n), (ev) => [-cur.get(ev)[2], ev]).slice(0, 8);
      for (const ev of pick) {
        const av = offs.filter((k) => k > 0 && deltas[k].has(ev) && deltas[k].get(ev)[1] > 0).map((k) => deltas[k].get(ev)[2] / deltas[k].get(ev)[1] / 1000);
        evs.push({ name: ev, cls: cur.get(ev)[0], waits: cur.get(ev)[1], us: cur.get(ev)[2], avg_nrm: av.length > 0 ? fsum(av) / av.length : null });
      }
    }
    evs = evs.slice(0, cap);
    const nogrant = evs.length > 0 && w.T.hist.err != null ? (w.T.hist.err === 'G' ? 'ORA-00942: table or view does not exist' : w.T.hist.err) : null;
    const hist = histograms(w, evs.map((e) => e.name));
    const [cards, rows, jsons] = [[], [], []];
    const changed = [];
    n_chg = n_same = n_vol = n_few = n_nop = 0;
    for (const [e_i, e] of enumerate(nogrant == null ? evs : [])) {
      let cc = new Map(range(KMIN, KMAX + 1).map((k) => [k, 0]));
      let [ct, nc, nt] = [copy(cc), copy(cc), copy(cc)];
      const [lc, hc, lt, ht] = range(4).map((_) => new Map([...cc.keys()].map((k) => [k, null])));
      let np_ = 0;
      let sum_n = 0;
      cur_n = cur_t = 0;
      for (const o of offs) {
        const hb = hist.get([e.name, o]) ?? new Map();
        const wc = new Map([...cc.keys()].map((k) => [k, Number(hb.get(k) ?? 0)]));
        const wt = new Map([...cc.keys()].map((k) => [k, wc.get(k) * mid(k)]));
        const tot = fsum([...wc.values()]);
        const ttot = fsum([...wt.values()]);
        if (o === 0) {
          [cc, ct] = [wc, wt];
          [cur_n, cur_t] = [tot, ttot];
        } else {
          sum_n += tot;
          if (tot >= MIN_N) {
            np_ += 1;
            for (k of cc.keys()) {
              nc.set(k, nc.get(k) + wc.get(k) / tot);
              nt.set(k, nt.get(k) + wt.get(k) / ttot);
              lc.set(k, Math.min(lc.get(k) == null ? 1 : lc.get(k), wc.get(k) / tot));
              hc.set(k, Math.max(hc.get(k) == null ? 0 : hc.get(k), wc.get(k) / tot));
              lt.set(k, Math.min(lt.get(k) == null ? 1 : lt.get(k), wt.get(k) / ttot));
              ht.set(k, Math.max(ht.get(k) == null ? 0 : ht.get(k), wt.get(k) / ttot));
            }
          }
        }
      }
      if (np_ > 0) {
        for (k of cc.keys()) {
          nc.set(k, nc.get(k) / np_);
          nt.set(k, nt.get(k) / np_);
        }
      }
      const nrm_n = n_prior > 0 ? sum_n / n_prior : null;
      const ratio = nrm_n ? cur_n / nrm_n : null;
      cp50 = cp95 = np50 = np95 = null;
      s_cc = s_nc = 0;
      for (k = KMIN; k <= KMAX; k++) {
        s_cc += cc.get(k);
        s_nc += nc.get(k);
        if (cur_n > 0) {
          if (cp50 == null && s_cc >= 0.5 * cur_n) {
            cp50 = k;
          }
          if (cp95 == null && s_cc >= 0.95 * cur_n) {
            cp95 = k;
          }
        }
        if (np_ > 0) {
          if (np50 == null && s_nc >= 0.5 - 1e-09) {
            np50 = k;
          }
          if (np95 == null && s_nc >= 0.95 - 1e-09) {
            np95 = k;
          }
        }
      }
      const M = MU_HTML;
      if (cur_n < MIN_N) {
        [cls, glyph, word] = ['few', '&middot;', 'too few waits'];
        head = 'too few waits to compare shapes (' + HL.fmt_int(cur_n) + ' in the Current window)';
        n_few += 1;
      } else if (np_ < 2) {
        [cls, glyph, word] = ['nop', '&middot;', 'no prior shape'];
        head = (np_ === 0 ? 'no prior window' : 'only one prior window') + ' with ' + String(MIN_N) + ' or more waits: too little history to call a change';
        n_nop += 1;
      } else if (cp95 - np95 >= 2 && Math.abs(cp50 - np50) <= 1) {
        [cls, glyph, word] = ['tail', '&#9650;', 'slow tail'];
        head = 'a slow tail appeared: p95 moved from the ' + brng(np95, M) + ' bucket to the ' + brng(cp95, M) + ' bucket, the median stayed at ' + brng(cp50, M);
      } else if (cp50 - np50 >= 2) {
        [cls, glyph, word] = ['up', '&#9650;', 'shifted slower'];
        head = 'the whole distribution moved slower: median from ' + brng(np50, M) + ' to ' + brng(cp50, M) + ', p95 from ' + brng(np95, M) + ' to ' + brng(cp95, M);
      } else if (np50 - cp50 >= 2) {
        [cls, glyph, word] = ['down', '&#9660;', 'shifted faster'];
        head = 'the whole distribution moved faster: median from ' + brng(np50, M) + ' to ' + brng(cp50, M) + ', p95 from ' + brng(np95, M) + ' to ' + brng(cp95, M);
      } else if (np95 - cp95 >= 2) {
        [cls, glyph, word] = ['gone', '&#9660;', 'tail gone'];
        head = 'the slow tail went away: p95 moved from the ' + brng(np95, M) + ' bucket to the ' + brng(cp95, M) + ' bucket';
      } else if (ratio != null && (ratio >= 2 || ratio <= 0.5)) {
        [cls, glyph, word] = ['vol', '&times;', 'volume only'];
        head = 'shape unchanged, ' + rx(ratio) + ' ' + (ratio >= 2 ? 'more waits' : 'the waits') + ' (p95 in the ' + brng(cp95, M) + ' bucket)';
        n_vol += 1;
      } else {
        [cls, glyph, word] = ['same', '=', 'shape unchanged'];
        head = 'median ' + brng(cp50, M) + ', p95 ' + brng(cp95, M);
        n_same += 1;
      }
      if (['tail', 'up', 'down', 'gone'].includes(cls)) {
        n_chg += 1;
        if (n_chg <= 2) {
          const lead = { tail: 'a slow tail appeared (p95 ', up: 'every wait got slower (median ', down: 'every wait got faster (median ' }[cls] ?? 'the slow tail went away (p95 ';
          const pair = ['tail', 'gone'].includes(cls) ? bnd(np95, M) + ' &rarr; ' + bnd(cp95, M) : bnd(np50, M) + ' &rarr; ' + bnd(cp50, M);
          changed.push('<b>' + HL.esc(e.name) + '</b>: ' + lead + pair + ')');
        }
      }
      /* display range */
      lo = hi = null;
      for (k = KMIN; k <= KMAX; k++) {
        const m = Math.max(cur_n > 0 ? cc.get(k) / cur_n : 0, cur_t > 0 ? ct.get(k) / cur_t : 0, nc.get(k), nt.get(k), hc.get(k) || 0, ht.get(k) || 0);
        if (m >= 0.002 && lo == null) {
          lo = k;
        }
        if (m >= 0.001) {
          hi = k;
        }
      }
      lo = lo == null ? 0 : lo;
      hi = Math.max(hi == null ? lo : hi, lo);
      if (cp50 != null) {
        [lo, hi] = [Math.min(lo, cp50), Math.max(hi, cp95)];
      }
      if (np50 != null) {
        [lo, hi] = [Math.min(lo, np50), Math.max(hi, np95)];
      }
      if (hi - lo > 19) {
        lo = hi - 19;
      }
      while (hi - lo < 7) {
        if (hi < KMAX) {
          hi += 1;
        } else {
          lo -= 1;
        }
      }
      const aid = HL.anchor_id('we', e.name);
      const [labs, rngs] = [[], []];
      const [jcc, jct, jnc, jnt, jlc, jhc, jlt, jht] = range(8).map((_) => []);
      for (let b = lo; b <= hi; b++) {
        const ks = range(b === lo ? KMIN : b, (b === hi ? KMAX : b) + 1);
        const s = [cc, ct, nc, nt, lc, hc, lt, ht].map((d) => fsum(ks.map((k) => d.get(k) || 0)));
        /* LEAST(s_hc, 1) / LEAST(s_ht, 1) */
        s[5] = Math.min(s[5], 1);
        s[7] = Math.min(s[7], 1);
        const first = b === lo;
        labs.push('"' + (b === lo ? '<' + bnd(b, MU_JS) : b === hi ? '>' + bnd(b - 1, MU_JS) : bnd(b, MU_JS)) + '"');
        rngs.push('"' + (b === lo ? 'under ' + bnd(b, MU_JS) : b === hi ? 'at least ' + bnd(b - 1, MU_JS) : brng(b, MU_JS)) + '"');
        jcc.push(jn(s[0], 0));
        jct.push(jn(s[1], 3));
        jnc.push(jn(s[2], 5));
        jnt.push(jn(s[3], 5));
        jlc.push(jn(s[4], 5));
        jhc.push(jn(s[5], 5));
        jlt.push(jn(s[6], 5));
        jht.push(jn(s[7], 5));
        const name = HL.esc(e.name);
        rows.push('<tr' + (first ? ' class="whfirst"' : '') + '><td>' + (first ? HL.ent(name, aid, 'event') : '<span class="whdim">' + name + '</span>') + '</td><td>' + (b === lo ? 'under ' + bnd(b, M) : b === hi ? 'at least ' + bnd(b - 1, M) : brng(b, M)) + '</td><td class="num" data-w="0">' + HL.fmt_int(s[0]) + '</td><td class="num" data-w="0">' + (cur_n > 0 ? pc(s[0] / cur_n) : '&mdash;') + '</td><td class="num">' + (np_ > 0 ? pc(s[2]) : '&mdash;') + '</td><td class="num">' + (np_ > 0 ? pc(s[4]) + '&ndash;' + pc(s[5]) : '&mdash;') + '</td><td class="num" data-w="0">' + (cur_t > 0 ? pc(s[1] / cur_t) : '&mdash;') + '</td><td class="num">' + (np_ > 0 ? pc(s[3]) : '&mdash;') + '</td></tr>');
      }
      const avg_cur = e.waits > 0 ? e.us / e.waits / 1000 : null;
      const sub = 'avg ' + (e.avg_nrm != null ? fms(e.avg_nrm) + ' &rarr; ' : '') + fms(avg_cur) + ' &middot; ' + HL.fmt_int(cur_n) + ' waits' + (ratio != null ? ' (' + rx(ratio) + ' normal)' : '') + (np_ > 0 ? ' &middot; normal from ' + String(np_) + ' prior window' + (np_ > 1 ? 's' : '') : '');
      cards.push('<article class="whc whc-' + cls + '" data-i="' + String(e_i) + '">' + '<h3>' + HL.ent(HL.esc(e.name), aid, 'event') + ' <small>' + HL.esc(e.cls) + '</small></h3>' + '<p class="whs">' + sub + '</p>' + '<p class="whw"><span class="whk"><i>' + glyph + '</i> ' + word + '</span> ' + head + '</p>' + '<div class="whp"></div></article>');
      jsons.push('{"n":"' + HL.json_escape(e.name) + '","cl":"' + HL.json_escape(e.cls) + '","k":"' + cls + '","nc":' + jn(cur_n, 0) + ',"nn":' + jn(nrm_n, 1) + ',"np":' + String(np_) + ',"lab":[' + labs.join(',') + '],"rg":[' + rngs.join(',') + ']' + ',"cc":[' + jcc.join(',') + '],"ct":[' + jct.join(',') + ']' + ',"mc":[' + jnc.join(',') + '],"mt":[' + jnt.join(',') + ']' + ',"lc":[' + jlc.join(',') + '],"hc":[' + jhc.join(',') + ']' + ',"lt":[' + jlt.join(',') + '],"ht":[' + jht.join(',') + ']}');
    }
    out.push('<section id="wait-hist" class="vw in-s in-a lib' + (n_chg > 0 ? ' lopen' : '') + '" style="--os:12"><h2>Wait latency histograms<small class="h2sub">The shape of each wait the averages hide</small></h2>');
    if (nogrant != null) {
      out.push('<p class="note">The latency histograms need SELECT on <code>DBA_HIST_EVENT_HISTOGRAM</code> (' + HL.esc(nogrant) + '). Every other section is unaffected.</p>');
      out.push(HL.lib_ls('wait-hist', 'needs SELECT on DBA_HIST_EVENT_HISTOGRAM'));
    } else if (!cur_ok) {
      out.push('<p class="note">The Current window was skipped (see Windows), so there is no Current shape to compare.</p>');
      out.push(HL.lib_ls('wait-hist', 'Current window skipped'));
    } else if (evs.length === 0) {
      out.push('<p class="note">No foreground wait time in the Current window.</p>');
      out.push(HL.lib_ls('wait-hist', 'no foreground waits in the Current window'));
    } else {
      const ns = n_same + n_vol;
      if (n_chg > 0) {
        reads = changed.join('; ') + (n_chg > 2 ? '; ' + String(n_chg - 2) + ' more changed shape' : '') + (ns > 0 ? '; ' + String(ns) + ' other event' + (ns > 1 ? 's' : '') + ' unchanged in shape' : '');
      } else if (ns > 0) {
        reads = 'the top ' + (ns > 1 ? String(ns) + ' ' : '') + 'wait' + (ns > 1 ? 's' : '') + ' kept ' + (ns > 1 ? 'their' : 'its') + ' shape' + (n_vol > 0 ? ' (' + String(n_vol) + ' changed only in volume)' : '');
      } else if (n_nop > 0) {
        reads = 'too little prior history to compare shapes';
      } else {
        reads = 'too few waits in the Current window to compare shapes';
      }
      if (n_few > 0 && (n_chg > 0 || ns > 0)) {
        reads += '; ' + String(n_few) + ' with too few waits';
      }
      out.push(HL.lib_ls('wait-hist', reads));
      out.push('<div class="whbar"><div class="whseg" role="group" aria-label="Weight the buckets by" hidden><button type="button" data-m="c" aria-pressed="true">By count</button><button type="button" data-m="t" aria-pressed="false">By time</button></div><span class="whlg"><i class="whsw whsw-c"></i>Current window</span><span class="whlg"><i class="whsw whsw-n"></i>normal (mean of prior windows)</span><span class="whlg"><i class="whsw whsw-b"></i>prior min&ndash;max</span><span class="whlg"><i class="whsw whsw-p"></i>median and p95</span></div>');
      out.push('<div class="whg">');
      out.push(...cards);
      out.push('</div>');
      out.push('<p class="whr"><b>Reads as:</b> ' + reads + '.</p>');
      out.push('<p class="whn">Buckets are Oracle&rsquo;s power-of-two latency bins (each twice as wide as the one before; &ldquo;8 ms&rdquo; = 4&ndash;8 ms). By time weights each bucket by its waits &times; its midpoint, an approximation of where the time went. Normal = the mean share over the prior valid windows with ' + String(MIN_N) + ' or more waits; a valid prior window without the event counts as zero waits, a skipped one is left out.</p>');
      out.push('<details class="whd"><summary>Every bucket, every event (' + String(rows.length) + ' rows)</summary><div class="whsc"><table class="whtbl" data-nosort data-nocount><thead><tr><th>Event</th><th>Wait time</th><th class="num" data-w="0">Current waits</th><th class="num" data-w="0">Current share</th><th class="num">Normal share</th><th class="num">Prior range</th><th class="num" data-w="0">Current time share</th><th class="num">Normal time share</th></tr></thead><tbody>');
      out.push(...rows);
      out.push('</tbody></table></div></details>');
      out.push('<script>window.AWR_DATA=window.AWR_DATA||{};AWR_DATA.waithist={"min":' + String(MIN_N) + ',"ev":[');
      for (const [i, j] of enumerate(jsons)) {
        out.push(j + (i < jsons.length - 1 ? ',' : ''));
      }
      out.push(']};</script>');
    }
    out.push('</section>');
    out.push(chrome.lib_script('js_waithist.plsql'));
    out.push('<!-- AWR-SECTION: ' + TAG + ' END -->');
    return out.join('\n');
  }
  return { TAG, MIN_N, KMIN, KMAX, MU_HTML, MU_JS, _round, jn, pc, bnd, brng, fms, rx, mid, histograms, emit };
})();
