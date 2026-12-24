/* sql/29_who.sql (Who added the load): the compared windows' foreground active
sessions by service, module, machine, program, user and, when the samples
hold more than one container, PDB; the values whose time rose first, a
"Reads as:" sentence, the library row text and the DB time card's "Who" row.

The page carries the 200 values with the most samples of the loaded history
per attribute; what lies beyond is one value more, counted with "others". */
mods.s29_who = (function () {
  const { anchor_id, anchor_uniq, band_span, band_z, delta_span, ent, esc, fmt_num, lib_ls, lib_news, nbu, num6, ora_round } = HL;
  const [C_KEEP, C_SHOW] = [40, 8];
  const [C_DOM, C_CARD, C_MIN] = [0.5, 0.3, 0.1];
  /* (code, word, head) */
  const DIMS = [['svc', 'service', 'Service'], ['mod', 'module', 'Module'], ['mch', 'machine', 'Machine'], ['prg', 'program', 'Program'], ['usr', 'user', 'User'], ['pdb', 'PDB', 'PDB']];
  const _NOV = ['(no service)', '(no module)', '(no machine)', '(no program)', '(no user)', '(no container)'];
  /* a view of names that could not be read ('G' = no grant) */
  function _err(e, what, view, names, as) {
    return e == null ? '' : e === 'G' ? ' ' + what + ' need SELECT on <code>' + view + '</code>; shown as ' + as + '.'
      : ' Could not read <code>' + view + '</code>: ' + esc(e) + '; ' + names + ' shown as ' + as + '.';
  }
  function _pct(p) {
    if (p >= 100.5) {
      return '&gt;100%';
    }
    if (p < 0.5) {
      return '&lt;1%';
    }
    return String(Math.trunc(ora_round(p, 0))) + '%';
  }
  /* shr_txt: a share inside a sentence; above 100% it reads as words. */
  function _shr(p) {
    return p >= 100.5 ? 'more than the whole rise, others fell' : _pct(p);
  }
  function _sgn(p) {
    if (p == null) {
      return '&mdash;';
    }
    if (p < 0) {
      return '&minus;' + fmt_num(-p);
    }
    return '+' + fmt_num(p);
  }
  function emit(w) {
    let _hd, _w, code, g, head, key, ls, rd, rk, tcs, tps, word, x;
    const out = ['<!-- AWR-SECTION: 29_who BEGIN -->'];
    const spa = 360 * w.win_hours;
    const valid = new Map(w.windows.map((win) => [win.week_offset, win.valid_flag]));
    const skip = new Map(w.windows.map((win) => [win.week_offset, win.skip_reason]));
    const curok = (valid.get(0) ?? null) === 'Y';
    const np_ = [...valid].filter(([k, v]) => k > 0 && v === 'Y').length;
    /* samples per (dimension, key, window) over the valid windows */
    const cells = w.who().slice(1);
    const [svc, usr, con] = [w.names('svc'), w.names('usr'), w.names('con')];
    const mycon = w.meta.con_id;
    const on = DIMS.map((_, g) => g < 5 || cells[5].size > 1);
    const con_name = (c) => con.map.get(c) || (c === '1' ? 'CDB$ROOT' : 'con_id ' + c);
    function _name(g, key, nk) {
      if (key === 'o') {
        const k = nk - C_KEEP;
        return '(' + String(k) + (cells[g].has('o') ? '+' : '') + (k === 1 ? ' other)' : ' others)');
      }
      if (key === 'n') {
        return _NOV[g];
      }
      const v = key.slice(1);
      if (g === 0) {
        return svc.map.get(v) || 'service hash ' + v;
      }
      if (g === 4) {
        const [u, c] = v.split(',');
        const own = +c === mycon || +c === 0;
        const nam = u === '0' ? 'SYS' : own ? usr.map.get(u) : null;
        return (nam || 'user id ' + u + (!on[5] && !own ? ' (container ' + c + ')' : '')) + (on[5] ? ' (' + con_name(c) + ')' : '');
      }
      return g === 5 ? con_name(v) : v;
    }
    /* the SQL's cut: rank by samples over all windows (ties by key), 40 kept */
    const xs = [];
    const nk = new Map();
    for (g = 0; g < DIMS.length; g++) {
      const ranked = sorted([...cells[g].keys()], (key) => [key === 'o' ? 1 : 0, -sum([...cells[g].get(key).values()]), key]);
      nk.set(g, ranked.length);
      for ([rk, key] of enumerate(ranked, 1)) {
        if (rk <= C_KEEP && key !== 'o') {
          xs.push({ g: g, rk: rk, key: key, s: copy(cells[g].get(key)) });
        } else {
          let o = iter(xs).find((x) => at(x, 'g') === g && at(x, 'key') === 'o') ?? null;
          if (o == null) {
            o = { g: g, rk: C_KEEP + 1, key: 'o', s: new Map() };
            xs.push(o);
          }
          for (const [wk, n] of items(at(at(cells, g), key))) {
            put_at(at(o, 's'), wk, get(at(o, 's'), wk, 0) + n);
          }
        }
      }
    }
    const memo = new Map();
    tcs = tps = 0;
    for (x of xs) {
      g = x.g;
      x.nam = _name(g, x.key, nk.get(g));
      x.ph = x.key === 'o' ? 'O' : x.key === 'n' ? 'P' : 'N';
      x.cs = curok ? x.s.get(0) ?? 0 : 0;
      x.ps = sum([...x.s].filter(([wk, n]) => wk > 0 && (valid.get(wk) ?? null) === 'Y').map(([wk, n]) => n));
      x.ri = x.cs * np_ - x.ps;
      x.cur = curok ? x.cs / spa : null;
      x.mu = np_ > 0 ? x.ps / np_ / spa : null;
      x.rise = curok && np_ > 0 ? x.cur - x.mu : null;
      const pv = range(1, w.weeks_back + 1).filter((k) => (valid.get(k) ?? null) === 'Y').map((k) => (x.s.get(k) ?? 0) / spa - x.mu);
      x.sd = np_ > 1 ? Math.sqrt(fsum(pv.map((d) => d * d)) / (np_ - 1)) : null;
      x.id = anchor_uniq(anchor_id('who', DIMS[g][0] + '-' + x.nam), DIMS[g][0] + ':' + x.key, memo);
      if (g === 0) {
        tcs += x.cs;
        tps += x.ps;
      }
    }
    const tcur = curok ? tcs / spa : null;
    const tmu = np_ > 0 ? tps / np_ / spa : null;
    const trise = curok && np_ > 0 ? tcur - tmu : null;
    const attr = curok && np_ >= 3 && !!(xs.length > 0) && trise >= C_MIN;
    function best_of(g, allowed) {
      let b = null;
      for (const x of xs) {
        if (x.g === g && allowed.includes(x.ph) && x.rise > 0 && (b == null || x.ri > b.ri || x.ri === b.ri && at(x, 'rk') < at(b, 'rk'))) {
          b = x;
        }
      }
      return b;
    }
    /* the reads-as sentence and the library row text */
    let opn = false;
    if (!curok) {
      rd = 'The Current window was skipped (' + esc(get(skip, 0) || 'no valid snapshots') + '), so who was active in it is unknown.';
      ls = 'Current window skipped';
    } else if (xs.length === 0) {
      rd = 'No foreground ASH samples in the compared windows.';
      ls = 'no foreground ASH samples';
    } else if (np_ < 3) {
      rd = (np_ === 0 ? 'No valid prior window' : 'Only ' + String(np_) + ' valid prior ' + (np_ === 1 ? 'window' : 'windows')) + ': too few to say who added load. Foreground activity in the Current window: ' + fmt_num(tcur) + '&nbsp;AAS.';
      ls = 'too few prior windows (' + String(np_) + ')';
    } else if (trise <= 0) {
      rd = 'Foreground activity did not rise: ' + fmt_num(tcur) + '&nbsp;AAS in the Current window against a prior mean of ' + fmt_num(tmu) + '&nbsp;AAS over ' + String(np_) + ' valid prior windows.';
      ls = 'foreground activity did not rise (' + fmt_num(tcur) + '&nbsp;AAS)';
    } else if (trise < C_MIN) {
      rd = 'Foreground activity rose by only ' + _sgn(trise) + '&nbsp;AAS (' + fmt_num(tcur) + '&nbsp;AAS against a prior mean of ' + fmt_num(tmu) + '): too little to attribute.';
      ls = 'foreground activity about normal (' + _sgn(trise) + '&nbsp;AAS)';
    } else {
      rd = 'Foreground activity rose by ' + _sgn(trise) + '&nbsp;AAS (' + fmt_num(tcur) + '&nbsp;AAS in the Current window against a prior mean of ' + fmt_num(tmu) + ' over ' + String(np_) + ' valid prior windows).';
      ls = _sgn(trise) + '&nbsp;AAS foreground';
      let [dm, sp, ndom, best, bshr] = ['', '', 0, null, null];
      for ([g, [, word, _hd]] of enumerate(DIMS)) {
        if (!on[g]) {
          continue;
        }
        const pk = best_of(g, ['N', 'P']);
        if (pk == null) {
          continue;
        }
        if (best == null || pk.rise / trise > bshr) {
          [best, bshr] = [pk, pk.rise / trise];
        }
        if (pk.rise >= C_DOM * trise) {
          ndom += 1;
          if (ndom === 1 && pk.rise / trise * 100 >= 100.5) {
            dm += ' ' + word + ' <b>' + esc(at(pk, 'nam')) + '</b> alone rose ' + _sgn(at(pk, 'rise')) + ', more than the whole rise (others fell)';
          } else if (ndom === 1) {
            dm += ' ' + _sgn(pk.rise) + ' of it came from ' + word + ' <b>' + esc(pk.nam) + '</b>';
          } else {
            dm += '; ' + word + ' <b>' + esc(pk.nam) + '</b> ' + _sgn(pk.rise);
          }
          if (ndom <= 2) {
            ls += (ndom === 1 ? '; ' : ', ') + word + ' ' + esc(pk.nam) + ' ' + _sgn(pk.rise) + ' (' + _shr(pk.rise / trise * 100) + ')';
          }
        } else {
          sp += (sp ? '; ' : '') + 'the largest ' + word + ' is <b>' + esc(pk.nam) + '</b> ' + _sgn(pk.rise) + ' (' + _shr(pk.rise / trise * 100) + ')';
        }
      }
      if (ndom > 0) {
        rd += dm + '.' + (sp ? ' Spread over several values: ' + sp + '.' : '');
        opn = true;
      } else if (best != null) {
        rd += ' The rise is spread: no single value carries half of it; the largest is ' + at(DIMS, at(best, 'g'))[1] + ' <b>' + esc(at(best, 'nam')) + '</b> ' + _sgn(at(best, 'rise')) + ' (' + _shr(bshr * 100) + ').';
        ls += '; spread, largest ' + at(DIMS, at(best, 'g'))[1] + ' ' + esc(at(best, 'nam')) + ' ' + _sgn(at(best, 'rise')) + ' (' + _shr(bshr * 100) + ')';
      }
    }
    out.push('<section id="who" class="vw in-s in-a lib' + (opn ? ' lopen' : '') + '" style="--os:19"><h2>Who added the load<small class="h2sub">Foreground active sessions by service, module, machine, program and user (ASH)</small></h2>');
    out.push(lib_ls('who', ls));
    if (curok && xs.length > 0) {
      out.push('<p class="who-tot" data-cur="' + num6(tcur) + '" data-mu="' + num6(tmu) + '" data-rise="' + num6(trise) + '" data-np="' + String(np_) + '">Foreground activity (ASH, sessions on CPU or in a non-idle wait): <b>' + fmt_num(tcur) + '&nbsp;AAS</b> in the Current window, ' + (np_ > 0 ? 'prior mean ' + fmt_num(tmu) + '&nbsp;AAS over ' + String(np_) + ' valid prior ' + (np_ === 1 ? 'window' : 'windows') + ', rise ' + _sgn(trise) + '&nbsp;AAS.' : 'no valid prior window.') + '</p>');
    }
    out.push('<p class="who-rd"><b>Reads as:</b> ' + rd + '</p>');
    function row_html(x) {
      const s = attr && x.rise > 0 ? x.rise / trise * 100 : null;
      const csv = [];
      for (let k = w.weeks_back; k > -1; k--) {
        csv.push((valid.get(k) ?? null) === 'Y' ? num6((x.s.get(k) ?? 0) / spa) : '');
      }
      const sh = s == null ? null : String(Math.trunc(Math.min(100, ora_round(s, 0))));
      return '<tr id="' + x.id + '" data-cur="' + num6(x.cur) + '" data-mu="' + num6(x.mu) + '" data-rise="' + num6(x.rise) + '" data-shr="' + (sh || '') + '"' + (x.ph !== 'N' ? ' data-ph="' + x.ph + '"' : '') + '>' + '<td class="who-v">' + esc(x.nam) + '</td>' + '<td class="num" data-w="0"><b>' + fmt_num(x.cur) + '</b></td>' + '<td class="num">' + fmt_num(x.mu) + '</td>' + '<td class="num">' + _sgn(x.rise) + '</td>' + '<td class="num">' + delta_span(x.cur, x.mu, null, 'Y') + '</td>' + '<td class="who-sh">' + (s != null ? '<span class="who-bar"><i style="--w:' + sh + '%"></i></span><span class="who-p">' + _pct(s) + '</span>' : '<span class="who-p">&mdash;</span>') + '</td>' + '<td class="trend" data-spark="' + csv.join(',') + '" data-spark-title="' + DIMS[x.g][2] + ' ' + esc(x.nam) + ' (AAS)"></td></tr>';
    }
    if (curok && xs.length > 0) {
      out.push('<div class="who-grid">');
      for ([g, [code, _w, head]] of enumerate(DIMS)) {
        if (!on[g]) {
          continue;
        }
        const vals = xs.filter((x) => x.g === g);
        const byrise = vals.some((x) => np_ > 0 && x.ri > 0);
        if (byrise) {
          sort_by(vals, (x) => [-x.ri, -x.cs, x.rk]);
        } else {
          sort_by(vals, (x) => [-at(x, 'cs'), at(x, 'rk')]);
        }
        let shown = 0;
        for (x of vals) {
          if (shown < C_SHOW && (!byrise || x.ri > 0)) {
            shown += 1;
          }
        }
        const thead = '<thead><tr><th>' + head + '</th><th class="num" data-w="0">Current (AAS)</th><th class="num">Prior mean</th><th class="num" title="Current minus the mean of the valid prior windows">Rise</th><th class="num">&Delta; vs mean</th><th title="this value&#39;s rise as a share of the rise in all foreground activity">Share of the rise</th><th class="trend">Trend</th></tr></thead>';
        out.push('<div class="who-dim" id="who-d-' + code + '" data-dim="' + code + '">' + '<h3>' + head + '<span class="who-nv">' + String(nk.get(g)) + (nk.get(g) === 1 ? ' value' : ' values') + (nk.get(g) > C_KEEP ? ', the ' + String(C_KEEP) + ' busiest kept' : '') + '</span></h3>');
        out.push('<table class="who-tbl" data-nocount>' + thead + '<tbody>');
        for (x of vals.slice(0, shown)) {
          out.push(row_html(x));
        }
        out.push('</tbody><tfoot><tr class="who-all" data-cur="' + num6(tcur) + '"><td>All foreground</td>' + '<td class="num" data-w="0"><b>' + fmt_num(tcur) + '</b></td><td class="num">' + fmt_num(tmu) + '</td><td class="num">' + _sgn(trise) + '</td><td class="num">' + delta_span(tcur, tmu, null, 'Y') + '</td><td></td><td></td></tr></tfoot></table>');
        if (vals.length > shown) {
          out.push('<details class="who-more"><summary>+ ' + String(vals.length - shown) + ' more</summary>' + '<table class="who-tbl" data-nocount>' + thead + '<tbody>');
          for (x of vals.slice(shown)) {
            out.push(row_html(x));
          }
          out.push('</tbody></table></details>');
        }
        out.push('</div>');
      }
      out.push('</div>');
    }
    out.push('<p class="note who-meth">One ASH sample = 10 s of a foreground session&#39;s time; AAS per window = samples &times; 10 s &divide; the window&#39;s length. Counted: FOREGROUND sessions on CPU or in a non-idle wait, in the valid compared windows (a sample in two overlapping windows counts for both), so the total compares with DB time. Per dimension the ' + String(C_KEEP) + ' values with the most samples are kept and the rest summed as &ldquo;others&rdquo;; the table lists the values whose time rose, the ' + String(C_SHOW) + ' largest rises first, the rest under &ldquo;+ n more&rdquo;. A parallel or job slave&#39;s number is folded: (P003) &rarr; (Pnnn). Rise = Current minus the mean of the valid prior windows. Evidence, not a finding: nothing here is scored or counted.' + (xs.length > 0 ? _err(svc.err, 'Service names', 'DBA_HIST_SERVICE_NAME', 'service names', 'hashes') + (on[5] ? _err(con.err, 'PDB names', 'DBA_HIST_PDB_INSTANCE', 'PDB names', 'con_id') : '') : '') + '</p>');
    out.push('</section>');
    /* the DB time card's "Who" row: module, else service, machine, user */
    if (attr) {
      let pick = null;
      for (g of [1, 0, 2, 4]) {
        const b = best_of(g, ['N']);
        if (b != null && b.rise >= C_CARD * trise) {
          pick = b;
          break;
        }
      }
      if (pick != null) {
        word = DIMS[pick.g][1];
        out.push('<div id="who-ev-src" hidden><div class="evr ev-who" data-who="' + pick.id + '" data-cur="' + num6(pick.cur) + '" data-mu="' + num6(pick.mu) + '" data-rise="' + num6(pick.rise) + '" data-trise="' + num6(trise) + '" title="Who added the load (foreground ASH): the ' + word + ' whose active sessions rose most. Its share is of the rise in all foreground activity. Not scored.">' + '<dt>Who</dt><dd><span class="id txt">' + word + ' ' + ent(esc(pick.nam), pick.id, 'who') + '</span><span class="de">' + nbu(_sgn(pick.rise) + ' AAS' + (pick.rise / trise * 100 >= 100.5 ? ', more than the whole rise in foreground activity (others fell)' : ' (' + _pct(pick.rise / trise * 100) + ' of the rise in foreground activity)')) + '</span></dd><div class="m">' + delta_span(pick.cur, pick.mu, null, 'Y') + band_span(band_z(pick.cur, pick.mu, pick.sd), null, 'sm', 'N', 10) + '<span class="ns">not scored</span></div></div></div>');
        out.push('<script>(function(){var d=document,x=d.getElementById("who-ev-src");if(!x)return;var c=d.getElementById("f-dbtime"),dl=c?c.querySelector("dl.ev"):null;if(dl){while(x.firstChild)dl.appendChild(x.firstChild);}x.parentNode.removeChild(x);})();</script>');
        /* plan 040 follow-up: the row opens for a value carrying half of the rise;
           when the card's Who row names such a value, the chrome shuts the row */
        if (opn && pick.rise >= C_DOM * trise) {
          out.push(lib_news('who', 'who:' + pick.id));
        }
      }
    }
    out.push('<!-- AWR-SECTION: 29_who END -->');
    return out.join('\n') + '\n';
  }
  return { emit };
})();
