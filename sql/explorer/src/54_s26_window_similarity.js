/* Twin of sql/26_window_similarity.sql (Window similarity).

The per-window metric values are section 07's recompute (s07_summary's
compute_findings: the same LOAD / METRIC / WAIT rows, their Current /
prior statistics and policy_bucket); the robust distance, the odd-one-out
rule, the suggestion's re-score, the prose and the payload mirror the
PL/SQL block top to bottom (same order, same tie rules). */
mods.s26_window_similarity = (function () {
  const s07_summary = mods.s07_summary;
  const { ilog10 } = MD;
  const CAP = 5;
  function _med(a) {
    a = sorted(a);
    const n = a.length;
    if (n === 0) {
      return null;
    }
    if (mod(n, 2) === 1) {
      return a[Math.floor((n + 1) / 2) - 1];
    }
    return (a[Math.floor(n / 2) - 1] + a[Math.floor(n / 2)]) / 2;
  }
  function _jn(p, dig = 15) {
    if (p == null) {
      return 'null';
    }
    if (p === 0) {
      return '0';
    }
    const n = dig - 1 - ilog10(p);
    let s = HL._rnd(p, n);
    if (s.includes('.')) {
      s = rstrip(rstrip(s, '0'), '.');
    }
    return s;
  }
  function _d1(p) {
    return p == null ? '&mdash;' : HL.to_char_fixed(p, 1);
  }
  function _d2(p) {
    return p == null ? '&mdash;' : HL.to_char_fixed(p, 2);
  }
  function _wdate(w, k) {
    const s = HL._wg_start(w, k);
    if (w.step_hours >= 24) {
      return HL._DY[weekday(s)] + ' ' + String(day_of(s)) + ' ' + HL._MON[month_of(s) - 1];
    }
    return at(HL._DY, weekday(s)) + ' ' + String(day_of(s)) + ' ' + at(HL._MON, month_of(s) - 1) + ' ' + strftime(s, '%H:%M');
  }
  function _wname(w, k) {
    if (k === 0) {
      return 'Current (' + _wdate(w, 0) + ')';
    }
    return '&minus;' + w.offset_labels[k - 1] + ' (' + _wdate(w, k) + ')';
  }
  function _off(w, k) {
    return k === 0 ? 'Current' : '&minus;' + at(w.offset_labels, k - 1);
  }
  function _flag(b) {
    return ['large', 'moderate'].includes(b);
  }
  class _M {
  }
  /* top3() of the PL/SQL: the three metrics that set the windows of
     a_set apart from those of b_set (ties keep the earlier metric). */
  function _top3(ms, a_set, b_set) {
    let cc, m, mi, sg, ti;
    const top = [];
    for ([mi, m] of enumerate(ms)) {
      if (m.vec !== 'Y') {
        continue;
      }
      const [cs, xa] = [[], []];
      for (const a of sorted([...a_set])) {
        if (m.x.has(a)) {
          xa.push(m.x.get(a));
          for (const b of sorted(b_set)) {
            if (m.x.has(b)) {
              cs.push(Math.min(Math.abs(m.x.get(a) - m.x.get(b)), CAP));
            }
          }
        }
      }
      const xb = sorted(b_set).filter((b) => m.x.has(b)).map((b) => m.x.get(b));
      if (cs.length === 0) {
        continue;
      }
      cc = _med(cs);
      const dv = _med(xa) - _med(xb);
      sg = (dv > 0) - (dv < 0);
      let j = top.length;
      while (j >= 1 && top[j - 1][1] < cc) {
        j -= 1;
      }
      if (j < 3 && cc > 0) {
        top.splice(j, 0, [mi, cc, sg]);
        top.length = Math.min(top.length, 3);
      }
    }
    let [parts, js] = ['', []];
    for ([ti, [mi, cc, sg]] of enumerate(top, 1)) {
      parts += ti > 1 && ti === top.length ? ' and ' : ti > 1 ? ', ' : '';
      parts += HL.esc(HL.metric_label(ms[mi].dom, ms[mi].nm)) + ' (' + (sg < 0 ? 'lower' : 'higher') + ')';
      js.push('[' + String(mi) + ',' + _jn(cc, 3) + ',' + String(sg) + ']');
    }
    return [parts || null, js.join(',')];
  }
  function emit(w) {
    let bt, c, cv, dist, f, first, i, j, k, kind, ls, m, madd, medd, mi, mu, nm, oddl, q, qi, reads, s, sd, si, st, t, thr, v;
    const wb = w.weeks_back;
    const valid = new Map(range(wb + 1).map((k) => [k, 'N']));
    for (const win of w.windows) {
      valid.set(win.week_offset, win.valid_flag);
    }
    const prs = range(1, wb + 1).filter((k) => valid.get(k) === 'Y');
    const np_ = prs.length;
    /* the metrics, ORDER BY domain, name (07's statistics and bucket) */
    const fs = sorted(s07_summary.compute_findings(w), (f) => [f.domain, f.name]);
    const wtot = new Map();
    for (f of fs) {
      if (f.domain === 'WAIT') {
        for ([k, v] of f.vals) {
          wtot.set(k, (wtot.get(k) ?? 0) + v);
        }
      }
    }
    const tot = wtot.get(0) ?? null;
    const ms = [];
    for (f of fs) {
      m = new _M();
      m.dom = f.domain;
      m.nm = f.name;
      m.cur = f.cur;
      m.mu = f.mu;
      m.sd = f.sd;
      m.n = f.n;
      m.shr = f.domain === 'WAIT' && tot && tot > 0 && f.cur != null ? f.cur / tot : null;
      const pol = HL.metric_policy(f.domain, f.name);
      m.canon = pol[1];
      m.dir = pol[2];
      m.minp = pol[3];
      m.mina = pol[4];
      m.grp = HL.card_group(HL.finding_family(f.domain, f.name));
      m.pb = f.bucket;
      m.vals = new Map([...f.vals].filter(([k, v]) => 0 <= k && k <= wb).map(([k, v]) => [k, v]));
      m.vec = 'N';
      m.md = null;
      m.sp = null;
      m.x = new Map();
      m.sb = [];
      ms.push(m);
    }
    /* the vector */
    let nvec = 0;
    for (m of ms) {
      if (m.canon !== 'Y') {
        continue;
      }
      let [tmp, mat] = [[], false];
      for (k = 0; k <= wb; k++) {
        if (valid.get(k) === 'Y' && m.vals.has(k)) {
          const a = m.vals.get(k);
          tmp.push(a);
          if (m.dom === 'WAIT') {
            if ((wtot.get(k) ?? null) && wtot.get(k) > 0 && a / wtot.get(k) >= (m.mina == null ? 0.02 : m.mina)) {
              mat = true;
            }
          } else if (m.mina == null || Math.abs(a) >= m.mina) {
            mat = true;
          }
        }
      }
      if (tmp.length >= 3 && mat) {
        m.md = _med(tmp);
        const dev = tmp.map((x) => Math.abs(x - m.md));
        m.sp = Math.max(1.4826 * _med(dev), 0.02 * Math.abs(m.md));
        if (m.sp === 0) {
          m.sp = 1.2533 * sum(iter(dev)) / len(tmp);
        }
        if (m.sp > 0) {
          m.vec = 'Y';
          nvec += 1;
          for (k = 0; k <= wb; k++) {
            if (valid.get(k) === 'Y' && m.vals.has(k)) {
              m.x.set(k, (m.vals.get(k) - m.md) / m.sp);
            }
          }
        }
      }
    }
    const d = new TMap();
    const dd = new Map();
    const odd = new Set();
    const tops = new Map();
    const topj = new Map();
    medd = madd = thr = cv = null;
    let maxk = null;
    const oddk = new Map();
    let nsg = 0;
    const sets = [];
    const gtop = [];
    if (np_ >= 3 && nvec > 0) {
      for (i = 0; i <= wb; i++) {
        if (valid.get(i) !== 'Y') {
          continue;
        }
        for (j = i + 1; j <= wb; j++) {
          if (valid.get(j) !== 'Y') {
            continue;
          }
          [s, c] = [0, 0];
          for (m of ms) {
            if (m.vec === 'Y' && m.x.has(i) && m.x.has(j)) {
              s += Math.min(Math.abs(m.x.get(i) - m.x.get(j)), CAP);
              c += 1;
            }
          }
          if (c > 0) {
            d.set([i, j], s / c);
            d.set([j, i], s / c);
          }
        }
      }
      for (q of prs) {
        t = prs.filter((r) => r !== q && d.has([q, r])).map((r) => d.get([q, r]));
        if (t.length > 0) {
          dd.set(q, _med(t));
        }
      }
      if (valid.get(0) === 'Y') {
        cv = _med(prs.filter((r) => d.has([0, r])).map((r) => d.get([0, r])));
      }
      t = prs.filter((q) => dd.has(q)).map((q) => dd.get(q));
      medd = _med(t);
      madd = t.length > 0 ? _med(t.map((x) => Math.abs(x - medd))) : null;
      if (medd != null) {
        thr = Math.max(medd + 3 * 1.4826 * madd, 1.5 * medd);
      }
      for (k of prs) {
        if (dd.has(k)) {
          if (maxk == null || dd.get(k) > dd.get(maxk)) {
            maxk = k;
          }
          if (thr != null && dd.get(k) > thr) {
            odd.add(k);
          }
        }
      }
      /* flagged windows alike each other form a group (connected components) */
      const comp = new Map(sorted([...odd]).map((k) => [k, k]));
      while (true) {
        c = 0;
        for (k of sorted([...comp.keys()])) {
          for (q of sorted([...comp.keys()])) {
            if (q !== k && d.has([k, q]) && d.get([k, q]) <= thr && comp.get(q) < comp.get(k)) {
              comp.set(k, comp.get(q));
              c += 1;
            }
          }
        }
        if (c === 0) {
          break;
        }
      }
      const csz = new Map();
      for (k of sorted([...comp.keys()])) {
        csz.set(comp.get(k), (csz.get(comp.get(k)) ?? 0) + 1);
      }
      for (k of sorted([...comp.keys()])) {
        if (csz.get(comp.get(k)) >= 2) {
          oddk.set(k, 2);
        } else {
          oddk.set(k, 1);
          nsg += 1;
        }
      }
      if (nsg > 0) {
        sets.push(['odd', new Set([...comp.keys()].filter((k) => oddk.get(k) === 1))]);
      }
      for (q of sorted([...csz.keys()])) {
        if (sets.length >= 4) {
          break;
        }
        if (csz.get(q) >= 2) {
          sets.push(['grp', new Set([...comp.keys()].filter((k) => comp.get(k) === q))]);
        }
      }
      for ([qi, k] of enumerate(prs)) {
        if (odd.has(k) || k === maxk) {
          const t1 = _top3(ms, new Set([k]), prs.filter((r) => r !== k));
          tops.set(k, t1[0]);
          topj.set(k, t1[1]);
        }
      }
      for ([kind, st] of sets) {
        gtop.push(_top3(ms, st, prs.filter((r) => !st.has(r)))[0]);
      }
    }
    const nodd = odd.size;
    /* the suggestions' re-score and the card counts */
    const cb = new Set(ms.filter((m) => m.canon === 'Y' && _flag(m.pb)).map((m) => m.grp));
    const cbn = cb.size;
    const [schg, sca] = [[], []];
    for ([si, [kind, st]] of enumerate(sets)) {
      let [ch, cg] = [0, new Set()];
      for (m of ms) {
        const vs = prs.filter((q) => !st.has(q) && m.vals.has(q)).map((q) => m.vals.get(q));
        const n = vs.length;
        mu = sd = null;
        if (n > 0) {
          mu = fsum(vs) / n;
          const sq = fsum(vs.map((x) => (x - mu) * (x - mu)));
          sd = n > 1 ? Math.sqrt(sq / (n - 1)) : 0;
        }
        const bk = HL.policy_bucket(m.dom, m.nm, null, m.cur, mu, sd, n, m.shr);
        m.sb.push(bk);
        if (bk !== m.pb) {
          ch += 1;
        }
        if (m.canon === 'Y' && _flag(bk)) {
          cg.add(m.grp);
        }
      }
      schg.push(ch);
      sca.push(cg.size);
    }
    function set_names(st) {
      return sorted([...st], null, true).map((k) => '&minus;' + w.offset_labels[k - 1]).join(', ');
    }
    function grp_txt(st, what) {
      const [lo, hi, n] = [min_by([...st]), max_by([...st]), st.size];
      const cont = prs.filter((q) => lo <= q && q <= hi).every((q) => st.has(q));
      const rec = cont && lo === prs[0];
      const old = cont && hi === prs.at(-1) && !has(rec);
      if (what === 'O') {
        return rec ? 'older ones' : has(old) ? 'more recent ones' : 'other priors';
      }
      if (what === 'E') {
        return rec || has(old) ? 'the baseline straddles a change' : has(cont) ? 'an episode inside the baseline' : 'they differ from the rest in the same way';
      }
      const rng = cont ? '&minus;' + w.offset_labels[hi - 1] + ' to &minus;' + w.offset_labels[lo - 1] + ', ' + _wdate(w, hi) + ' to ' + _wdate(w, lo) : set_names(st);
      return 'The ' + String(n) + (rec ? ' most recent' : has(old) ? ' oldest' : '') + ' prior windows' + (what === 'Y' ? ' (' + rng + ')' : '');
    }
    /* reads as / row text */
    if (np_ < 3) {
      reads = 'Only ' + String(np_) + ' valid prior window' + (np_ === 1 ? '' : 's') + ': judging whether the baseline is sound needs at least 3, so there is nothing to compare.';
      ls = (np_ === 0 ? 'no valid prior window' : 'only ' + String(np_) + ' valid prior window' + (np_ === 1 ? '' : 's')) + ': nothing to compare';
    } else if (nvec === 0 || medd == null) {
      reads = 'No metric clears its materiality floor in enough windows to compare the windows.';
      ls = 'no material metric to compare the windows on';
    } else if (nodd === 0) {
      reads = 'The ' + String(np_) + ' prior windows are alike: none stands out. The most distant, ' + _wname(w, maxk) + ', is ' + _d1(at(dd, maxk)) + ' robust spreads from the others (odd past ' + _d1(thr) + ').';
      if (cv != null) {
        reads += ' The Current window, the one being judged, sits ' + _d1(cv) + ' from the priors.';
      }
      ls = 'the ' + String(np_) + ' prior windows are alike (no odd one out)';
    } else {
      [reads, first] = ['', null];
      if (nsg > 0) {
        [oddl, c] = ['', 0];
        for (q of prs.slice().reverse()) {
          if ((oddk.get(q) ?? null) === 1) {
            c += 1;
            oddl += (c > 1 && c === nsg ? ' and ' : c > 1 ? ', ' : '') + _wname(w, q);
            if (first == null || at(dd, q) > at(dd, first)) {
              first = q;
            }
          }
        }
        reads = (nsg === 1 ? 'Window ' : 'Windows ') + oddl + (nsg === 1 ? ' is' : ' are') + ' unlike the other priors';
        if (tops.get(first) ?? null) {
          reads += (nsg === 1 ? ', mostly in ' : ' (' + _wname(w, first) + ' mostly in ') + tops.get(first) + (nsg > 1 ? ')' : '');
        }
        reads += (nsg === 1 ? '. Its' : '. The largest') + ' distance from the other priors is ' + _d1(dd.get(first)) + ' robust spreads (odd past ' + _d1(thr) + ').';
      }
      for ([si, [kind, st]] of enumerate(sets)) {
        if (kind === 'grp') {
          reads += (reads ? ' ' : '') + grp_txt(st, 'Y') + ' form a group of their own, unlike the ' + grp_txt(st, 'O') + (gtop[si] ? ', mostly in ' + gtop[si] : '') + ': ' + grp_txt(st, 'E') + '.';
        }
      }
      for ([si, [kind, st]] of enumerate(sets)) {
        reads += si === 0 ? ' Without ' : '; without ';
        reads += (kind === 'odd' ? set_names(st) : sets.length - (nsg > 0 ? 1 : 0) === 1 ? 'the group' : 'the group ' + set_names(st)) + ', ';
        reads += schg[si] === 0 ? 'no metric changes bucket' : schg[si] === 1 ? '1 metric changes bucket' : String(schg[si]) + ' metrics change bucket';
        reads += ' and the findings go from ' + String(cbn) + ' to ' + String(sca[si]);
      }
      reads += '; the what-if below shows the details.';
      if (nsg > 0 && sets.length === 1) {
        ls = _wname(w, first) + ' is unlike the other priors' + (nsg > 1 ? ' (' + String(nsg) + ' odd windows)' : '') + (schg[0] === 0 ? '; dropping it changes no finding' : '; the what-if shows what changes without it');
      } else if (nsg > 0) {
        ls = _wname(w, first) + ' is an odd one out and ' + String(sets[1][1].size) + ' prior windows form a group of their own';
      } else {
        ls = String(len(sets[0][1])) + ' prior windows form a group unlike the ' + grp_txt(sets[0][1], 'O') + ' (' + grp_txt(sets[0][1], 'E') + ')';
      }
    }
    const out = ['<!-- AWR-SECTION: 26_window_similarity BEGIN -->'];
    out.push('<section id="win-sim" class="vw in-s in-a lib' + (nodd > 0 ? ' lopen' : '') + '" style="--os:16"><h2>Window similarity<small class="h2sub">Is the baseline itself sound, and what if a window is dropped?</small></h2>');
    out.push(HL.lib_ls('win-sim', ls));
    if (np_ < 3 || nvec === 0 || medd == null) {
      out.push('<p class="note">' + reads + '</p></section>');
    } else {
      out.push('<p class="winsim-rd"><b>Reads as:</b> ' + reads + '</p>');
      out.push('<div class="winsim-app" id="winsim-app" hidden><div class="winsim-p1"><h3>How alike the windows are</h3><p class="winsim-cap">Each cell compares two windows over ' + String(nvec) + ' metrics: the stronger the shade, the further apart (in robust spreads). Below, each window\'s distance from the prior windows; the dashed line is the odd-one-out threshold.</p><div class="winsim-lg" aria-hidden="true"></div><div class="winsim-plot" id="winsim-mx"></div></div><div class="winsim-p2"><h3>What if a window is dropped?</h3><p class="winsim-cap">Click a prior window to take it out of the baseline; every metric is re-scored against the windows left, with the same rule as the findings.</p><div class="winsim-chips" id="winsim-chips" role="group" aria-label="Prior windows in the baseline"></div><div class="winsim-act"><button type="button" class="winsim-btn" id="winsim-reset" disabled>Reset</button></div><div class="winsim-res" id="winsim-res" aria-live="polite"></div></div></div>');
      out.push('<p class="note winsim-nojs">The matrix and the what-if are drawn by the page script; every distance is in the table below.</p>');
      if (wb + 1 > 20) {
        out.push('<details class="winsim-full"><summary>Distance from the priors, per window (' + String(wb + 1) + ' windows)</summary>');
      }
      out.push('<div class="winsim-tw"><table class="winsim-tbl" id="winsim-tbl" data-nosort data-nocount><thead><tr><th>Window</th><th>Start</th><th class="num">Distance from the priors</th><th>Status</th><th>Differs most in</th></tr></thead><tbody>');
      for (k = wb; k > -1; k--) {
        const cls = valid.get(k) === 'N' ? 'skip' : odd.has(k) ? 'winsim-fl' : null;
        s = HL._wg_start(w, k);
        const start = HL._DY[weekday(s)] + ' ' + strftime(s, '%d') + ' ' + HL._MON[month_of(s) - 1] + ' ' + strftime(s, '%Y %H:%M');
        if (valid.get(k) === 'N') {
          dist = '&mdash;';
        } else if (k === 0) {
          dist = _d2(cv);
        } else {
          dist = dd.has(k) ? _d2(dd.get(k)) : '&mdash;';
        }
        if (valid.get(k) === 'N') {
          st = 'skipped, not scored';
        } else if (k === 0) {
          st = 'Current, the window being judged';
        } else if ((oddk.get(k) ?? null) === 2) {
          st = '<span class="winsim-odd">&#9650; in a group unlike the rest</span>';
        } else if (odd.has(k)) {
          st = '<span class="winsim-odd">&#9650; odd one out</span>';
        } else {
          st = 'alike';
        }
        const dm = valid.get(k) === 'Y' && k > 0 && tops.has(k) ? tops.get(k) ?? null : null;
        out.push('<tr id="winsim-w' + String(k) + '"' + (cls ? ' class="' + cls + '"' : '') + '>' + '<td data-w="' + String(k) + '">' + (k === 0 ? 'Current' : '&minus;' + w.offset_labels[k - 1]) + '</td>' + '<td>' + start + '</td><td class="num">' + dist + '</td><td>' + st + '</td>' + '<td>' + (dm || '') + '</td></tr>');
      }
      out.push('</tbody></table></div>');
      if (wb + 1 > 20) {
        out.push('</details>');
      }
      out.push('<p class="winsim-cap">Threshold: a prior window is odd when its distance is above ' + _d2(thr) + ' (the larger of the median ' + _d2(medd) + ' + 3 &times; 1.4826 &times; MAD ' + _d2(madd) + ' and 1.5 &times; the median).</p>');
      const nw = wb + 1;
      if (nw <= 20) {
        let line = '<details class="winsim-full"><summary>The full matrix as a table (' + String(nw) + ' &times; ' + String(nw) + ')</summary><div class="winsim-tw"><table class="winsim-mt" data-nosort data-notools><thead><tr><th></th>';
        for (j = wb; j > -1; j--) {
          line += '<th class="num" data-w="' + String(j) + '">' + (j === 0 ? 'Cur' : '&minus;' + w.offset_labels[j - 1]) + '</th>';
        }
        out.push(line + '</tr></thead><tbody>');
        for (i = wb; i > -1; i--) {
          line = '<tr><th data-w="' + String(i) + '">' + (i === 0 ? 'Cur' : '&minus;' + w.offset_labels[i - 1]) + '</th>';
          for (j = wb; j > -1; j--) {
            line += '<td class="num">' + (i === j ? '' : d.has([i, j]) ? _d2(d.get([i, j])) : '&mdash;') + '</td>';
          }
          out.push(line + '</tr>');
        }
        out.push('</tbody></table></div></details>');
      } else {
        out.push('<p class="winsim-cap">The full ' + String(nw) + ' &times; ' + String(nw) + ' matrix is too large for a table; hover the chart for any pair (the per-window distances above are its summary).</p>');
      }
      out.push('<script>window.AWR_DATA=window.AWR_DATA||{};AWR_DATA.winsim={"cap":' + _jn(CAP, 3) + ',"thr":' + _jn(thr, 6) + ',"medd":' + _jn(medd, 6) + ',"cv":' + _jn(cv, 6) + ',"nvec":' + String(nvec) + ',');
      const parts = [];
      for (k = wb; k > -1; k--) {
        const ddv = k === 0 ? _jn(cv, 6) : dd.has(k) ? _jn(dd.get(k), 6) : 'null';
        parts.push('{"o":' + String(k) + ',"v":"' + valid.get(k) + '","dd":' + ddv + ',"odd":' + String(oddk.get(k) ?? 0) + ',"top":[' + (topj.get(k) ?? '') + ']}');
      }
      out.push('"w":[' + parts.join(',') + '],');
      out.push('"m":[');
      for ([mi, m] of enumerate(ms)) {
        const lab = HL.metric_label(m.dom, m.nm);
        const vals = range(wb, -1, -1).map((k) => valid.get(k) === 'Y' && m.vals.has(k) ? _jn(m.vals.get(k)) : 'null').join(',');
        out.push((mi > 0 ? ',' : '') + '{"d":"' + m.dom + '","n":"' + HL.json_escape(m.nm) + '"' + ',"l":"' + HL.json_escape(lab) + '"' + ',"k":"' + m.canon + '","dir":"' + m.dir + '"' + ',"p":' + _jn(m.minp) + ',"a":' + _jn(m.mina) + ',"sh":' + _jn(m.shr) + ',"g":"' + HL.json_escape(m.grp) + '"' + ',"pb":"' + m.pb + '","sb":[' + m.sb.map((b) => '"' + b + '"').join(',') + ']' + ',"vec":' + (m.vec === 'Y' ? '1' : '0') + ',"md":' + _jn(m.md) + ',"sp":' + _jn(m.sp) + ',"lk":"' + HL.json_escape(HL.ent(HL.esc(lab), HL.finding_anchor(m.dom, m.nm), 'metric')) + '"' + ',"v":[' + vals + ']}');
      }
      out.push('],"dm":[');
      for (i = wb; i > -1; i--) {
        const row = range(wb, i, -1).map((j) => d.has([i, j]) ? _jn(d.get([i, j]), 4) : 'null').join(',');
        out.push((i < wb ? ',' : '') + '[' + row + ']');
      }
      const sug = [];
      for ([si, [kind, st]] of enumerate(sets)) {
        sug.push('{"k":"' + kind + '","drop":[' + sorted([...st], null, true).map((k) => String(k)).join(',') + '],"chg":' + String(schg[si]) + ',"ca":' + String(sca[si]) + '}');
      }
      out.push('],"cb":' + String(cbn) + ',"sug":[' + sug.join(',') + ']};</script>');
      /* plan 038: the verdict's "Baseline check" note (the suggestion that
         changes the most metrics, the first on a tie, with at least 3
         valid prior windows left) */
      let bs = null;
      for ([si, [kind, st]] of enumerate(sets)) {
        if (schg[si] > 0 && np_ - st.size >= 3 && (bs == null || schg[si] > schg[bs])) {
          bs = si;
        }
      }
      if (bs != null) {
        [kind, st] = sets[bs];
        if (kind === 'grp') {
          bt = grp_txt(st, 'Y') + ' form a group unlike the ' + grp_txt(st, 'O') + '.';
        } else if (len(st) === 1) {
          bt = 'The prior window ' + _wname(w, min_by(iter(st))) + ' is unlike the other prior windows.';
        } else if (len(st) <= 6) {
          const names = sorted(iter(st), null, true).map((k) => _wname(w, k));
          let bw = '';
          for ([c, nm] of enumerate(iter(names), 1)) {
            bw += (c > 1 && c === len(names) ? ' and ' : c > 1 ? ', ' : '') + nm;
          }
          bt = 'The prior windows ' + bw + ' are unlike the other prior windows.';
        } else {
          bt = String(len(st)) + ' prior windows (' + set_names(st) + ') are unlike the other prior windows.';
        }
        bt += ' Scored without ' + (st.size === 1 ? 'it' : 'them') + ', ' + String(schg[bs]) + (schg[bs] === 1 ? ' metric changes' : ' metrics change') + ' bucket' + (sca[bs] > cbn ? ' and the findings rise from ' + String(cbn) + ' to ' + String(sca[bs]) : at(sca, bs) < cbn ? ' and the findings fall from ' + String(cbn) + ' to ' + String(at(sca, bs)) : ', though the findings stay at ' + String(cbn)) + '.';
        out.push('<div id="base-src" hidden><ul><li class="hn-base" data-sug="' + String(bs) + '" data-chg="' + String(schg[bs]) + '" data-cb="' + String(cbn) + '" data-ca="' + String(sca[bs]) + '"><span class="hw"><b class="hl">Baseline check:</b> ' + bt + ' <a class="go" href="#win-sim">Window similarity&nbsp;&rarr;</a></span></li></ul></div>');
        const L = chrome.put_lines(chrome.sql_path('sql/26_window_similarity.sql'));
        i = enumerate(L).filter(([k, [t]]) => t.startsWith('<script>(function(){var d=document,s=d.getElementById("base-src")')).map(([k, [t]]) => k)[0] ?? null;
        out.push(L[i][0]);
        if (nodd > 0) {
          out.push(HL.lib_news('win-sim', 'note:hn-base'));
        }
      }
      out.push('</section>');
    }
    out.push(chrome.lib_script('js_winsim.plsql'));
    out.push('<!-- AWR-SECTION: 26_window_similarity END -->');
    return out.join('\n');
  }
  return { CAP, _med, _jn, _d1, _d2, _wdate, _wname, _off, _flag, _M, _top3, emit };
})();
