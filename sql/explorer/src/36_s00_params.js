/* Python twin of sql/00_params.sql: the report masthead (header.report),
the verdict line (in-flight z-score recompute), the DB-time strip chart
over the full compared span, the <nav class="toc"> rail and every
client-side chrome <script>.

Walks the SQL's DBMS_OUTPUT.PUT_LINE calls top to bottom.  The literal-
only stretches (the masthead chart IIFE and the whole chrome JS after
the nav) are lifted verbatim from the SQL via awrdemo.chrome.put_lines;
only the dynamic PUT_LINEs are ported by hand. */
mods.s00_params = (function () {
  const { esc, mean_sd, z_and_pct, ts_min, ts_sec, hh24, dy, mon_dd, to_char_fixed, finding_family, is_canonical, policy_bucket, day_name, wg_attr, wg_ruler_put } = HL;
  const SQL_PATH = chrome.sql_path('sql/00_params.sql');
  const H = 3600;
  /* {(domain, name): {week_offset: value}} over the VALID windows. */
  function _window_values(w) {
    let cnt, ev, us, wc;
    const out = new TMap();
    function put(dom, name, k, v) {
      if (v == null) {
        return;
      }
      setdefault(out, [dom, name], new Map()).set(k, v);
    }
    for (const win of w.valid_windows) {
      const m = w.window_metrics(win);
      if (m == null) {
        continue;
      }
      const dur = m.dur_sec;
      /* LOAD: cross-instance delta / span */
      for (const st of w.load_targets) {
        const v = HL.load_total(m, st);
        if (v != null && dur > 0) {
          put('LOAD', st, win.week_offset, v / dur);
        }
      }
      /* METRIC: AVG(snap_value) over the window's snaps */
      for (const mt of w.metric_targets) {
        if (m.sysmetric.has(mt)) {
          put('METRIC', mt, win.week_offset, m.sysmetric.get(mt));
        }
      }
      /* WAIT: per wait_class (non-Idle), seconds waited per second.  The SQL
         applies the template's wait_event_targets filter (like 07); the demo
         is the comprehensive template, whose '*' sentinel keeps every event.
         DBA_HIST_SYSTEM_EVENT, all sessions (time_waited_micro) */
      const by_cls = new Map();
      for ([ev, [wc, cnt, us]] of m.sys_waits) {
        if (wc == null || wc === 'Idle') {
          continue;
        }
        by_cls.set(wc, (by_cls.get(wc) ?? 0) + us);
      }
      for ([wc, us] of by_cls) {
        if (dur > 0) {
          put('WAIT', 'Wait class: ' + wc, win.week_offset, us / dur / 1000000);
        }
      }
    }
    return out;
  }
  /* wait_fg_rows / wait_fg (v1.7 impact, owner decision 2026-11-20): per
     wait class, Current minus the prior mean of the FOREGROUND time waited
     per second, AAS; the card order only, never scored.  The class rows'
     SYSTEM_EVENT rows, foreground columns (m.sys_waits_fg: 0 for a
     background-only event).  Same as s07's copy. */
  function _fg_wait_deltas(w) {
    let cnt, ev, us, vals, wc;
    const by_cls = new Map();
    for (const win of w.valid_windows) {
      const m = w.window_metrics(win);
      if (m == null) {
        continue;
      }
      const per = new Map();
      for ([ev, [wc, cnt, us]] of m.sys_waits_fg) {
        if (wc == null || wc === 'Idle') {
          continue;
        }
        per.set(wc, (per.get(wc) ?? 0) + us);
      }
      for ([wc, us] of per) {
        if (m.dur_sec > 0) {
          setdefault(by_cls, wc, new Map()).set(win.week_offset, us / m.dur_sec / 1000000);
        }
      }
    }
    const out = new Map();
    for ([wc, vals] of by_cls) {
      const cur = vals.get(0) ?? null;
      const mu = mean_sd([...vals].filter(([k, v]) => k > 0).map(([k, v]) => v))[0];
      out.set('Wait class: ' + wc, cur != null && mu != null ? cur - mu : null);
    }
    return out;
  }
  /* The PL/SQL v_scored collection, ORDER BY ABS(NVL(z,0)) DESC, name:
     dicts with domain / name / z / pct / n / bucket / family / canonical /
     cur / mu / sd (bucket from the per-metric policy for every row). */
  function scored_rows(w) {
    const rows = [];
    const allv = _window_values(w);
    const fg = _fg_wait_deltas(w);
    const wait_tot = sum([...allv].filter(([[d], v]) => d === 'WAIT').map(([[d], v]) => v.get(0) ?? 0));
    for (const [[dom, name], vals] of allv) {
      const cur = vals.get(0) ?? null;
      const priors = [...vals].filter(([k, v]) => k > 0).map(([k, v]) => v);
      let [mu, sd, n] = mean_sd(priors);
      if (cur == null && mu == null) {
        continue;
      }
      /* Float artifact guard (demo-only): priors that are the SAME value
         in the synthetic model (e.g. a constant per-read latency) leave a
         tilde1e-16 STDDEV residue in binary floats where Oracle's decimal
         NUMBER gives exactly 0 (-> flat baseline, z NULL).  Treat a sigma
         below 1e-9 of |mean| as the 0 it would be on the real DB. */
      if (sd != null && mu != null && sd <= 1e-09 * Math.abs(mu)) {
        sd = 0;
      }
      let [z, pct] = z_and_pct(cur, mu, sd);
      if (n < 3) {
        z = null;
      }
      const share = dom === 'WAIT' && wait_tot > 0 && cur != null ? cur / wait_tot : null;
      /* the PL/SQL pass: per-metric policy (sql/lib/metric_policy.plsql) */
      const bucket = policy_bucket(dom, name, null, cur, mu, sd, n, share);
      rows.push({ domain: dom, name: name, z: z, pct: pct, n: n, bucket: bucket, family: finding_family(dom, name), canonical: is_canonical(dom, name), cur: cur, mu: mu, sd: sd, fg_d: dom === 'WAIT' ? fg.get(name) ?? null : null });
    }
    sort_by(rows, (r) => [-Math.abs(r.z || 0), r.name]);
    return rows;
  }
  /* v_pct_cls, v_pct_txt (F5 glyph treatment). */
  function _pct_markup(pct) {
    if (pct == null) {
      return ['up', '&mdash;'];
    }
    const cls = pct >= 0 ? 'up' : 'down';
    const txt = '<span class="g">' + (pct >= 0 ? '&#9650;' : '&#9660;') + '</span> ' + to_char_fixed(Math.abs(pct), 0) + '%';
    return [cls, txt];
  }
  function _lines() {
    return chrome.put_lines(SQL_PATH);
  }
  function _index(L, text, start = 0) {
    for (let i = start; i < L.length; i++) {
      if (L[i][0] === text) {
        return i;
      }
    }
    throw new Error('anchor not found in 00_params.sql: ' + text.slice(0, 60));
  }
  function _literal_slice(L, i, j) {
    const bad = range(i, j + 1).filter((k) => !(L[k][1]));
    if (bad.length > 0) {
      throw new Error('00_params.sql PUT_LINE #' + bad.slice(0, 5) + ' not literal-only');
    }
    return range(i, j + 1).map((k) => L[k][0]);
  }
  /* The PL/SQL single pass + card order: counts and the card groups. */
  function _verdict_state(w, scored) {
    const st = { n_moved: 0, n_impr: 0, n_normal: 0, n_usable: 0, max_n: 0, dbt: null, cpu: null };
    const [lead, gsev, gz, imp] = [new Map(), new Map(), new Map(), new Map()];
    for (const [i, r] of enumerate(scored)) {
      if ((r.n || 0) > st.max_n) {
        st.max_n = r.n;
      }
      if (r.domain === 'LOAD' && r.name === 'DB time') {
        st.dbt = r;
      } else if (r.domain === 'LOAD' && r.name === 'DB CPU') {
        st.cpu = r;
      }
      /* impact (v1.7, helpers.impact_group / time_added): every row,
         flagged or not; a wait class counts its foreground time only */
      const ig = HL.impact_group(r.domain, r.name, r.family);
      if (ig && HL.time_added(r.domain, r.name, r.cur, r.mu, r.fg_d) != null) {
        imp.set(ig, HL.time_added(r.domain, r.name, r.cur, r.mu, r.fg_d));
      }
      if (r.z != null) {
        st.n_usable += 1;
      }
      if (r.canonical !== 'Y') {
        continue;
      }
      if (['large', 'moderate'].includes(r.bucket)) {
        st.n_moved += 1;
        const g = HL.card_group(r.family);
        if (!lead.has(g)) {
          lead.set(g, r);
          gsev.set(g, 0);
          gz.set(g, 0);
        } else if (HL.lead_better(g, r.bucket, r.family, r.z, lead.get(g).bucket, lead.get(g).family, lead.get(g).z, HL.metric_label(r.domain, r.name), HL.metric_label(lead.get(g).domain, lead.get(g).name))) {
          lead.set(g, r);
        }
        gsev.set(g, Math.max(gsev.get(g), HL.sev_rank(r.bucket)));
        gz.set(g, Math.max(gz.get(g), Math.abs(r.z || 0)));
      } else if (['typical', 'improved', 'noted', 'flat baseline'].includes(r.bucket)) {
        st.n_normal += 1;
        if (r.bucket === 'improved') {
          st.n_impr += 1;
        }
      }
    }
    st.order = HL.card_order(new Map([...lead.keys()].map((g) => [g, [gsev.get(g), gz.get(g), imp.get(g) ?? null]])));
    st.lead = lead;
    st.gsev = gsev;
    st.imp = imp;
    return st;
  }
  /* window.AWR_WIN (00_params.sql v_win_json). */
  function _win_json(w) {
    const out = [];
    for (let k = w.weeks_back; k > -1; k--) {
      const [s0, e0] = [HL._wg_start(w, k), HL._wg_end(w, k)];
      const win = w.windows[k];
      out.push('{"o":' + String(k) + ',"d":"' + HL.wg_date(w, k) + '"' + ',"l":"' + (k === 0 ? 'current' : '-' + w.offset_labels[k - 1]) + '"' + ',"s":"' + ts_min(s0) + '","e":"' + ts_min(e0) + '"' + ',"t":"' + dy(s0) + ' ' + strftime(s0, '%d') + ' ' + mon_dd(s0).slice(0, 3) + ', ' + hh24(s0) + '-' + hh24(e0) + '"' + ',"v":"' + (win.valid ? 'Y' : 'N') + '"}');
    }
    return '{"np":' + String(w.weeks_back) + ',"w":[' + out.join(',') + ']}';
  }
  function _hero(w, st) {
    let n_valid;
    const o = [];
    const put = (x) => o.push(x);
    const order = st.order;
    put('<section id="verdict" class="vw in-s hero" aria-label="Verdict">');
    if (st.n_usable === 0) {
      n_valid = iter(w.windows).filter((x) => x.week_offset > 0 && has(x.valid)).length;
      put('<h1 class="verdict quiet">Too little history to score this window.</h1>');
      put('<p class="because">Scoring needs at least 3 valid prior windows; ' + String(n_valid) + ' of ' + String(w.weeks_back) + ' ' + (n_valid === 1 ? 'is' : 'are') + ' valid here (<a href="#windows">Windows</a>). The values are still listed in <a href="#findings">Findings</a>.</p>');
    } else if (order.length === 0) {
      put('<h1 class="verdict quiet">Nothing moved beyond its normal range.</h1>');
      put('<p class="because">All ' + String(at(st, 'n_normal')) + ' scored metrics sit within their normal range over the prior ' + String(at(st, 'max_n')) + ' window' + (at(st, 'max_n') === 1 ? '' : 's') + (at(st, 'n_impr') > 0 ? '; ' + String(at(st, 'n_impr')) + ' improved' : '') + '.</p>');
    } else {
      let v = '';
      for (const [k, g] of enumerate(order.slice(0, 2))) {
        const r = st.lead.get(g);
        v += (k ? '; ' : '') + HL.ent(esc(HL.metric_label(r.domain, r.name)), HL.finding_anchor(r.domain, r.name), 'metric');
        v += ' ' + HL.move_txt(r.cur, r.mu, r.bucket);
        if (g === 'DBTIME' && r.name === 'DB time' && st.dbt && st.cpu) {
          const sp = HL.time_split(st.dbt.cur, st.dbt.mu, st.cpu.cur, st.cpu.mu);
          v += { W: ', all wait', w: ', mostly wait', c: ', mostly CPU', m: ', CPU and wait alike' }[sp] ?? '';
        }
        if (g === 'IO') {
          v += '<span class="vx" data-vx="io" hidden></span>';
        }
      }
      put('<h1 class="verdict">' + v + '.</h1>');
    }
    put('<p class="because" id="because-slot" hidden></p>');
    put('<div class="att" id="att-slot" hidden></div>');
    const [nn, ni] = [st.n_normal, st.n_impr];
    /* v1.7 one count: a finding is a card (00_params.sql v_ncl / v_ncm) */
    const ncl = order.filter((g) => st.gsev.get(g) === 2).length;
    const ncm = order.length - ncl;
    put('<ul class="pills" id="pills" aria-label="Counts">' + (order.length > 0 ? '<li class="pl-find"><a href="#findings"><b>' + String(order.length) + '</b> finding' + (order.length === 1 ? '' : 's') + '<span class="pl-sev">' + (ncl > 0 ? '<i class="dotk large" aria-hidden="true"></i>' + String(ncl) + ' large' : '') + (ncm > 0 ? '<i class="dotk moderate" aria-hidden="true"></i>' + String(ncm) + ' moderate' : '') + '</span></a></li>' : '') + '<li class="pl-normal"><a href="#s-normal"><b>' + String(nn) + '</b> metric' + (nn === 1 ? '' : 's') + ' normal</a></li>' + (ni > 0 ? '<li><a href="#s-normal"><b>' + String(ni) + '</b> improved</a></li>' : '') + '</ul>');
    /* plan 039: the "Thin baseline" note for 3 to 5 valid prior windows (a static
       li in the slot, 00_params.sql; 17 / 26 add their notes around it) */
    n_valid = w.windows.filter((x) => x.week_offset > 0 && x.valid).length;
    const conf = st.n_usable > 0 ? HL.conf_verdict(n_valid) : null;
    if (conf != null) {
      put('<ul class="hnotes" id="narrative-slot">' + conf + '</ul>');
    } else {
      put('<ul class="hnotes" id="narrative-slot" hidden></ul>');
    }
    const [target_end_s, requested_s] = [ts_sec(w.target_end), ts_sec(w.target_end_requested)];
    if (requested_s !== target_end_s) {
      put('<p class="snapnote">Requested end ' + esc(requested_s.slice(0, 16)) + ' had no snapshot within 15 min &mdash; snapped to last snapshot ' + esc(target_end_s.slice(0, 16)) + '</p>');
    }
    if (w.meta.dbid_skipped) {
      put('<p class="snapnote" id="dbid-note">This container has AWR histories that overlap in time. This report reads DBID ' + w.dbid_list.replaceAll(',', ', ') + ', not DBID ' + w.meta.dbid_skipped.replaceAll(',', ', ') + '. Set <code>DBIDS</code> to choose.</p>');
    }
    put('</section>');
    return o;
  }
  /* 00_params.sql's v1.6.0 Timeline skeleton: the grid's ruler (dates as
     pin buttons) and six empty lanes. */
  function _timeline(w) {
    let ct;
    const cells = range(w.weeks_back, -1, -1).map((k) => '<div class="c' + (k === 0 ? ' cur' : '') + '" data-w="' + String(k) + '"></div>').join('');
    function lane_h(lid, title, kind, cap = null, note = null, noun = null) {
      return '<div class="lane" id="lane-' + lid + '" data-kind="' + kind + '"' + (note ? ' data-note="' + note + '"' : '') + (noun ? ' data-noun="' + noun + '"' : '') + ' role="rowgroup" hidden><div class="r gh2" role="row"><div class="l" role="rowheader"><button class="lt2" type="button" aria-expanded="true"><i class="car" aria-hidden="true"></i><span class="lti">' + title + '</span></button></div>' + cells + '<div class="g" role="cell"><span class="meta"></span></div>' + (cap ? '<div class="cap"><span>' + cap + '</span></div>' : '') + '</div><div class="lrows"></div></div>';
    }
    const st = w.target_end - w.win_hours * 3600;
    if ([24, 168].includes(w.step_hours)) {
      ct = new Map([[168, day_name(st) + ' '], [24, 'Daily ']]).get(w.step_hours) + hh24(st) + '&ndash;' + hh24(w.target_end);
    } else {
      ct = 'Every ' + w.step_label + ', ' + w.win_label + ' windows';
    }
    const o = [];
    o.push('<section id="timeline" class="vw in-t"><h2>Timeline<small class="h2sub">Down a column: one window. Across a row: when it started.</small></h2><p class="tl-nojs">The Timeline is drawn by the page script; with JavaScript off it is not drawn, and every number it would show is in the sections below.</p>');
    o.push(wg_ruler_put(w, '<div class="panel gridwrap wg hov" id="tl"' + wg_attr(w) + ' role="table" aria-label="Current vs ' + String(w.weeks_back) + ' prior windows, one column per window">', '<span class="ct">' + ct + '</span><span class="cs">' + String(w.weeks_back + 1) + ' windows</span><nav class="jumpnav" aria-label="Jump to lane"><a href="#lane-metrics">Load</a><a href="#lane-waits">Waits</a><a href="#lane-sql">SQL</a><a href="#lane-config">Config</a>' + (w.profile_days > 0 ? '<a href="#day-profile">Day</a>' : '') + '</nav>', '<span class="gt" id="tl-gt">vs prior mean</span><span class="gs" id="tl-gs">click a date to pin</span>', 'Y', '<div class="gbody" id="tl-body"><div class="gin" id="tl-in">'));
    o.push(lane_h('activity', 'Activity', 'ash', null, 'ASH, not scored'));
    o.push(lane_h('metrics', 'Headline and load', 'scored'));
    o.push(lane_h('waits', 'Waits', 'scored', 'wait classes and events in AAS', null, 'events'));
    o.push(lane_h('objects', 'Where the reads land', 'ranked', null, 'ranked, not scored'));
    o.push(lane_h('sql', 'SQL', 'sql', 'elapsed s; a dash = not in the top ' + String(w.top_n)));
    o.push(lane_h('config', 'Configuration', 'config'));
    o.push('</div></div></div></section>');
    o.push('<section id="s-all" class="vw in-a vhead"><h2>All sections<small class="h2sub">Every table of the report</small></h2></section>');
    return o;
  }
  function emit(w) {
    const o = [];
    const put = (x) => o.push(x);
    put('<!-- AWR-SECTION: 00_params BEGIN -->');
    const scored = scored_rows(w);
    const st = _verdict_state(w, scored);
    put('<script>(function(){try{var s=localStorage.getItem("awr-theme");var d=s?s==="dark":(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(d)document.body.classList.add("dark");}catch(e){}})();</script>');
    const L = _lines();
    /* the early view script */
    put(L.filter(([t, ok]) => ok && t.startsWith('<script>(function(){var v="summary"')).map(([t, ok]) => t)[0] ?? null);
    put(L.filter(([t, ok]) => ok && t.startsWith('<script>window.AWR_ls=')).map(([t, ok]) => t)[0] ?? null);
    put('<a class="skip" href="#main-start">Skip to report</a>');
    /* ---- v1.6.0 top bar (hand-ported: DEFINEs + the Current window) -- */
    const cur_start = w.target_end - w.win_hours * 3600;
    put('<div class="topbar" id="topbar"><div class="db"><b>' + esc(w.db_name) + '</b><span>' + esc(w.host_name) + ' &middot; ' + esc(w.db_version) + ' &middot; DBID ' + String(w.dbid) + (w.dbid_list.includes(',') ? ' &middot; all DBIDs ' + w.dbid_list.replaceAll(',', ', ') : '') + '</span></div><div class="win"><span class="cchip">Current</span><b>' + dy(cur_start) + ' ' + strftime(cur_start, '%d') + ' ' + mon_dd(cur_start).slice(0, 3) + ', ' + hh24(cur_start) + '&ndash;' + hh24(w.target_end) + '</b><span>vs ' + String(w.weeks_back) + ' prior window' + (w.weeks_back === 1 ? '' : 's') + ', every ' + w.step_label + (w.template === 'comprehensive' ? '' : ' &middot; template <code>' + esc(w.template) + '</code>') + '</span></div><span class="sp"></span><div class="seg" role="group" aria-label="View"><button type="button" data-v="summary" aria-pressed="true" title="The answer: verdict, finding cards, what changed, checked and normal">Summary</button><button type="button" data-v="timeline" aria-pressed="false" title="The compared windows side by side">Timeline</button><button type="button" data-v="all" aria-pressed="false" title="Every section and every scored row">All sections</button></div><button type="button" id="sum-btn" class="sum-btn" hidden aria-haspopup="dialog" aria-expanded="false" title="Copy the verdict and the findings as Markdown, for a ticket or a chat">Copy summary</button><button type="button" id="theme-toggle" class="theme-icon-btn" aria-pressed="false" aria-label="Toggle dark mode" title="Switch between light and dark color theme"><svg class="icon-sun" ' +
        'viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.5v3M12 18.5v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2.5 12h3M18.5 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><svg class="icon-moon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M20.5 14.7A8.5 8.5 0 0 1 9.3 3.5a8.5 8.5 0 1 0 11.2 11.2z" fill="currentColor"/></svg></button></div>');
    /* ---- nav rail (hand-ported: profile_days CASE) -------------------- */
    put('<nav class="toc"><div class="rail-brand"><span>AWR &middot; Timeline comparison</span></div><span class="rail-cur"></span><button type="button" class="rail-menu-btn" id="rail-menu-btn" aria-expanded="false" aria-label="Show section list">&#9776;</button><div class="rail-filter"><input type="text" id="row-filter" autocomplete="off" placeholder="Filter rows&#8230;" aria-label="Filter table rows across the report"><span class="kbd">&#8984;K</span></div><div class="rail-list"><b>Overview</b><a href="#activity" data-nodot>Activity, whole span</a><b>Summary</b><a href="#verdict" data-nodot>Verdict</a><a href="#findings">Findings</a><a href="#s-changes" data-nodot hidden>What changed around it</a><a href="#s-normal" data-nodot>Checked and normal</a><a href="#s-lib" data-nodot>Evidence library</a><b>Timeline</b><a href="#lane-activity" data-nodot>Activity</a><a href="#lane-metrics">Headline and load</a><a href="#lane-waits">Waits</a><a href="#lane-objects" data-nodot>Where the reads land</a><a href="#lane-sql">SQL</a><a href="#lane-config" data-nodot>Configuration</a><b>Diagnosis</b><a href="#load-response" data-nodot>Load vs response time</a><a href="#release-delta" data-nodot>Before / after release</a><a href="#who" data-nodot>Who added the load</a><b>Workload</b><a href="#load">Load profile</a><a href="#metrics">Metrics</a><a href="#waits-fg">Waits &mdash; foreground</a><a href="#wait-hist" data-nodot>Wait latency</a><a href="#waits-bg">Waits &mdash; background</a><b>SQL</b><a href="#topsql">Top SQL</a><a href="#topsql-ash">Top SQL &mdash; ASH</a>' +
        (w.meta.sqlmon === 'N' ? '' : '<a href="#sqlmon">SQL Monitor</a>') + '<b>Storage &amp; config</b><a href="#segment-io">Segment I/O</a><a href="#file-io">File I/O</a><a href="#param-changes">Parameters</a><b>Whole span</b><a href="#onset" data-nodot>Trend breaks</a><a href="#host-memory" data-nodot>Host and memory</a><a href="#windows">Windows</a><a href="#win-sim" data-nodot>Window similarity</a>' + (w.profile_days > 0 ? '<a href="#day-profile">Day profile</a>' : '') + '<b id="rail-ref">Reference</b><a href="#about" data-nodot>About this report</a></div><div class="rail-foot"><button type="button" class="view-btn" id="view-btn" aria-expanded="false" aria-controls="view-panel" title="Report view options">View &#9662;</button><div class="view-panel" id="view-panel"><button type="button" id="next-finding" class="next-finding" title="Jump to the next large (critical) finding"><span>&darr; next large finding</span><span class="keys">J K</span></button></div></div></nav>');
    /* ---- every chrome <script> after the nav, verbatim, up to <main> --- */
    const i_nav = range(L.length).find((i) => L[i][0].startsWith('<nav class="toc">')) ?? null;
    const i_main = _index(L, '<main id="main-start">', i_nav);
    o.push(..._literal_slice(L, i_nav + 1, i_main));
    /* ---- AWR_WIN + the verdict hero (hand-ported) ---------------------- */
    put('<script>window.AWR_WIN=' + _win_json(w) + ';</script>');
    o.push(..._hero(w, st));
    /* ---- the Activity charts' skeleton (literal in the SQL: lifted) ----
       emitted right after the verdict hero (plan 023): from its <section>
       to the PUT_LINE that closes it ("...</div></section>") */
    const i_act = range(L.length).find((i) => L[i][0].startsWith('<section id="activity"')) ?? null;
    const i_end = range(i_act, L.length).find((i) => L[i][0].endsWith('</div></section>')) ?? null;
    o.push(..._literal_slice(L, i_act, i_end));
    /* ---- the Timeline skeleton (hand-ported) --------------------------- */
    o.push(..._timeline(w));
    put('<!-- AWR-SECTION: 00_params END -->');
    return o.join('\n');
  }
  return { SQL_PATH, H, _window_values, _fg_wait_deltas, scored_rows, _pct_markup, _lines, _index, _literal_slice, _verdict_state, _win_json, _hero, _timeline, emit };
})();
