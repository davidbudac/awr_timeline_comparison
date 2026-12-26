"""Server-rendered HTML via string.Template. No template engine dependency
(stdlib only) -- every dynamic value goes through html.escape before it
touches a template, mirroring the SQL side's DBMS_XMLGEN.CONVERT convention
(CONTRIBUTING.md, "SQL*Plus traps").

Deliberately plain: clean and functional pages, no styling framework.
One inline <style> block loosely echoes the fleet report's dark palette
(sql/_style.sql's --panel/--crit/--warn/--ok tokens) without trying to be a
byte-for-byte copy.
"""

import datetime
import html
import json
import math
import time
import urllib.parse
from string import Template

from . import config as config_mod
from . import fleetconf, records, rerun, snapcal

_STYLE = r"""
:root {
  --paper:#eceef1; --panel:#ffffff; --panel-2:#f4f6f8;
  --ink:#12161d; --ink-soft:#333a45; --muted:#5d6672;
  --border:#d9dfe6; --rule:#c9d1da; --line-soft:#e3e8ee;
  --accent:#1f5fa8; --accent-bg:#e6eef8;
  --crit:#b01c1c; --warn:#8a5a00; --ok:#1f7a4d;
  --crit-bg:#f7e2e2; --warn-bg:#f6ecd6; --ok-bg:#dff0e6;
}
/* Dark palette: body.dark (in-page toggle, persisted under the report's
   own "awr-theme" localStorage key, so the console, the reports and this
   server agree) -- the early script in _PAGE applies it before paint and
   falls back to prefers-color-scheme when nothing is stored. */
body.dark {
  --paper:#0f1319; --panel:#161b23; --panel-2:#1d232d;
  --ink:#e7ecf2; --ink-soft:#bcc5d1; --muted:#8591a0;
  --border:#2a323d; --rule:#333c48; --line-soft:#242c36;
  --accent:#5b9bd8; --accent-bg:#1a2634;
  --crit:#e5675c; --warn:#e0a53a; --ok:#43bb82;
  --crit-bg:#2e1b1b; --warn-bg:#2c2413; --ok-bg:#13271d;
}
:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition:none !important; animation:none !important; } }
header.top .theme-btn {
  margin-left:auto; font:inherit; font-size:12px; padding:4px 10px; border-radius:6px;
  border:1px solid var(--rule); background:var(--panel-2); color:var(--ink-soft); cursor:pointer;
}
table th { cursor:pointer; user-select:none; }
table th.asc::after { content:" \2191"; color:var(--accent); }
table th.desc::after { content:" \2193"; color:var(--accent); }
.tbl-filter { font:inherit; font-size:13px; padding:5px 9px; border-radius:6px; margin:0 0 10px;
  border:1px solid var(--rule); background:var(--panel-2); color:var(--ink); width:260px; max-width:100%; }
* { box-sizing:border-box; }
body {
  margin:0; background:var(--paper); color:var(--ink);
  font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
}
.mono { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; }
.tnum { font-variant-numeric:tabular-nums; }
header.top {
  padding:14px 20px; background:var(--panel); border-bottom:1px solid var(--border);
  display:flex; align-items:center; gap:18px; flex-wrap:wrap;
}
header.top h1 { font-size:16px; margin:0; font-weight:650; letter-spacing:.01em; }
header.top nav a { color:var(--muted); text-decoration:none; margin-right:14px; font-size:13px; }
header.top nav a:hover { color:var(--accent); }
main { max-width:1100px; margin:0 auto; padding:20px; }
.card {
  background:var(--panel); border:1px solid var(--border); border-radius:8px;
  padding:16px 18px; margin-bottom:16px;
}
.card h2 {
  font-size:10.5px; margin:0 0 12px; text-transform:uppercase;
  letter-spacing:.06em; color:var(--muted); font-weight:600;
}
table { width:100%; border-collapse:collapse; font-size:13px; }
th, td { text-align:left; padding:6px 9px; border-bottom:1px solid var(--line-soft); }
th {
  color:var(--muted); font-weight:600; font-size:10px; text-transform:uppercase;
  letter-spacing:.05em; background:var(--panel-2); border-bottom:1px solid var(--rule);
}
th.num, td.num { text-align:right; }
td.num { font-variant-numeric:tabular-nums; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; }
tr:hover td { background:var(--panel-2); }
tr:last-child td { border-bottom:none; }
a { color:var(--accent); text-decoration:none; }
a:hover { text-decoration:underline; }
.badge, .pill {
  display:inline-block; font-weight:650; border:1px solid transparent;
  font-variant-numeric:tabular-nums;
}
.badge { padding:1px 8px; border-radius:10px; font-size:11px; }
.pill { padding:1px 7px; border-radius:4px; font-size:11px; }
.badge.success, .pill.ok { color:var(--ok); background:var(--ok-bg); border-color:var(--ok); }
.badge.partial, .pill.warn { color:var(--warn); background:var(--warn-bg); border-color:var(--warn); }
.badge.failed, .pill.crit { color:var(--crit); background:var(--crit-bg); border-color:var(--crit); }
.badge.running { color:var(--accent); background:var(--accent-bg); border-color:var(--accent); }
.badge.queued, .badge.skipped, .pill.dead, .pill.z {
  color:var(--muted); background:var(--panel-2); border-color:var(--border);
}
.dot { display:inline-block; width:9px; height:9px; border-radius:50%; margin-right:7px; vertical-align:middle; }
.dot.crit { background:var(--crit); } .dot.warn { background:var(--warn); }
.dot.ok { background:var(--ok); } .dot.dead { background:var(--muted); }
form { margin:0; }
form.inline { display:inline; }
button, input[type=submit] {
  font:inherit; font-size:13px; background:var(--accent); color:#fff; border:none;
  border-radius:5px; padding:6px 13px; cursor:pointer;
}
button.secondary { background:var(--panel-2); color:var(--ink); border:1px solid var(--border); }
button:hover { filter:brightness(1.08); }
.muted { color:var(--muted); }
.error-banner {
  background:var(--crit-bg); border:1px solid var(--crit);
  color:var(--crit); padding:8px 12px; border-radius:6px; margin-bottom:14px; font-size:13px;
}
.security-note {
  font-size:12px; color:var(--muted); margin-top:24px;
  border-top:1px solid var(--line-soft); padding-top:12px;
}
pre.log {
  background:#0a0d12; color:#d6dde6; padding:12px 14px; border-radius:6px; overflow:auto;
  max-height:420px; font-size:12px; line-height:1.45; white-space:pre-wrap; word-break:break-all;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; border:1px solid var(--rule);
}
.kv { display:grid; grid-template-columns:130px 1fr; gap:5px 14px; font-size:13px; align-items:baseline; }
.kv .k { color:var(--muted); font-size:12px; }
code { font-size:12px; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; }
/* latest-report masthead strip */
.latest { display:flex; align-items:baseline; gap:14px; flex-wrap:wrap; }
.latest .rlink { font-size:16px; font-weight:650; }
.latest .rlink a { color:var(--ink); }
.latest .rlink a:hover { color:var(--accent); }
.latest .ts { color:var(--muted); font-size:12px; font-variant-numeric:tabular-nums; }
.counts { display:flex; gap:6px; margin-left:auto; }
.alias { font-weight:600; }
.notes { color:var(--muted); font-size:12px; }
.run-actions { margin-top:14px; }
.counts.left { margin:0 0 10px; }
fieldset.group {
  border:0; border-top:1px solid var(--line-soft); margin:0; padding:12px 0; min-width:0;
  display:grid; grid-template-columns:100px 1fr; gap:4px 18px;
}
fieldset.group:first-of-type { border-top:0; padding-top:0; }
fieldset.group legend { float:left; padding:0; font-size:13px; font-weight:600; }
.params { display:grid; grid-template-columns:repeat(3,1fr); gap:12px 18px; align-items:start; }
.params .field.wide { grid-column:span 3; }
.params label { font-size:12px; color:var(--muted); }
.params input, .params select {
  display:block; width:100%; height:32px; margin-top:3px; font:inherit; font-size:13px; padding:5px 8px;
  border-radius:6px; border:1px solid var(--rule); background:var(--panel-2); color:var(--ink);
}
.params [aria-invalid] { border-color:var(--crit); }
.field-error { margin:3px 0 0; font-size:12px; color:var(--crit); overflow-wrap:anywhere; }
td.act { text-align:right; white-space:nowrap; }
.presets { display:grid; grid-template-columns:1fr 1fr; gap:8px 32px; margin-bottom:10px; }
.preset { display:flex; align-items:center; gap:12px; padding:4px 8px; border-radius:6px; }
.preset .name { flex:1; }
.preset.on { background:var(--accent-bg); }
/* one line per report: the comparison takes what is left and is cut */
.reports td { white-space:nowrap; }
.reports td.cmp { width:99%; max-width:0; overflow:hidden; text-overflow:ellipsis; }
.pagehead { font-size:20px; font-weight:650; margin:0 0 14px; }
button.link { background:none; color:var(--accent); padding:0; }
button.link:hover { text-decoration:underline; filter:none; }
/* snapshot calendar: one row per day, one cell per hour */
#calendar { border-bottom:1px solid var(--line-soft); margin-bottom:14px; padding-bottom:12px; }
.cal-head { display:flex; align-items:baseline; gap:12px; margin-bottom:8px; font-size:13px; }
.cal-head form { margin-left:auto; }
.cal-old { color:var(--warn); }
.repo-warn { color:var(--warn); }
p.repo { margin:0 0 10px; font-size:13px; overflow-wrap:anywhere; }
td.alias .repo { display:block; font-size:12px; font-weight:400; }
.cal { max-height:330px; overflow-y:auto; font-size:11px; font-variant-numeric:tabular-nums; }
.cal .d { display:grid; grid-template-columns:104px repeat(24,1fr); gap:2px; margin-bottom:2px; align-items:center; }
.cal .h { position:sticky; top:0; z-index:1; background:var(--panel); color:var(--muted); text-align:center; padding-bottom:2px; }
.cal .c, .cal-key i { display:block; height:18px; padding:0; border-radius:3px; border:1px solid transparent; }
.cal button.c, .cal-key i { border-color:var(--rule); background:color-mix(in srgb, var(--accent) var(--s,0%), var(--panel)); }
.cal .l1, .cal-key .l1 { --s:14%; } .cal .l2, .cal-key .l2 { --s:30%; } .cal .l3, .cal-key .l3 { --s:48%; }
.cal .l4, .cal-key .l4 { --s:68%; } .cal .l5, .cal-key .l5 { --s:90%; }
.cal button.g, .cal-key .g { border-style:dashed; border-color:var(--muted); }
.cal .r, .cal-key .r { box-shadow:inset 0 -5px 0 var(--crit); }
.cal button.c:hover { filter:none; border:1px solid var(--ink); }
.cal .c[aria-pressed=true] { outline:2px solid var(--ink); outline-offset:0; }
.cal-key { display:flex; flex-wrap:wrap; align-items:center; gap:4px 16px; margin-top:8px; font-size:12px; color:var(--muted); }
.cal-key span { display:flex; align-items:center; gap:4px; }
.cal-key i { width:18px; height:14px; }
.cal-key i.none { border-color:transparent; background:none; }
/* /view/<run_id>: toolbar above the report, which scrolls in its own frame */
body.view { display:flex; flex-direction:column; height:100vh; }
.bar { background:var(--panel); border-bottom:1px solid var(--border); padding:8px 14px; font-size:13px; }
.bar .row { display:flex; flex-wrap:wrap; align-items:center; gap:6px 18px; }
.bar .row + .row { margin-top:7px; }
.bar h1 { font-size:14px; font-weight:650; margin:0; }
.bar .end { margin-left:auto; display:flex; align-items:center; gap:14px; }
.bar .set { display:flex; align-items:center; gap:6px; color:var(--muted); font-size:12px; }
.seg { display:inline-flex; }
.seg button { border-radius:0; margin-left:-1px; padding:3px 10px; font-size:12px; }
.seg button:first-of-type { border-radius:5px 0 0 5px; margin-left:0; }
.seg button:last-of-type { border-radius:0 5px 5px 0; }
.seg button:only-of-type { border-radius:5px; }
.seg button[aria-pressed=true] { background:var(--accent-bg); border-color:var(--accent); color:var(--accent); font-weight:650; z-index:1; }
.seg button:disabled { cursor:default; filter:none; }
.seg button:disabled:not([aria-pressed=true]) { color:var(--muted); opacity:.55; }
.bar .note { padding:5px 10px; border-radius:6px; background:var(--accent-bg); }
.bar .error-banner { margin:0; padding:5px 10px; }
body.view iframe { flex:1; width:100%; min-height:0; border:0; background:var(--paper); }
body.view .wait { flex:1; width:100%; min-height:0; overflow:auto; padding:14px; }
body.view .wait pre.log { max-height:none; margin:0 0 12px; }
"""

_PAGE = Template(
    r"""<title>$title</title>
<style>$style</style>
<script>(function(){try{var s=localStorage.getItem("awr-theme");var d=s?s==="dark":(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(d)document.documentElement.classList.add("dark-early");}catch(e){}})();</script>
<header class="top">
  <h1>AWR Fleet Server</h1>
  <nav>
    <a href="/">Home</a>
    <a href="/runs">Run history</a>
  </nav>
  <button type="button" class="theme-btn" id="themeToggle" aria-pressed="false"
    title="Switch between light and dark color theme">Dark mode</button>
</header>
<main>
$body
<p class="security-note">No authentication. Reports may expose SQL text,
hostnames and usernames: keep this on localhost or on a private network
(tailnet), or put a reverse proxy with a login in front.</p>
</main>
<script>
(function(){
  /* theme: same "awr-theme" key as the fleet console and the single-DB report */
  var b=document.getElementById('themeToggle');
  if(document.documentElement.classList.contains('dark-early')) document.body.classList.add('dark');
  function sync(){ var on=document.body.classList.contains('dark'); if(b){ b.setAttribute('aria-pressed',on?'true':'false'); b.textContent=on?'Light mode':'Dark mode'; } }
  if(b) b.addEventListener('click',function(){ var on=document.body.classList.toggle('dark'); try{localStorage.setItem('awr-theme',on?'dark':'light');}catch(e){} sync(); });
  sync();
  /* click-to-sort on every table header (numeric-aware, blanks last) */
  function num(s){ var t=s.replace(/[,%\s]/g,''); return /^-?\d+(\.\d+)?$$/.test(t)?parseFloat(t):null; }
  document.addEventListener('click',function(ev){
    var th=ev.target.closest&&ev.target.closest('table th'); if(!th) return;
    var tb=th.closest('table'), rows=[].slice.call(tb.querySelectorAll('tr')).filter(function(r){return r.querySelector('td');});
    var idx=[].indexOf.call(th.parentNode.children,th), desc=!th.classList.contains('desc');
    [].forEach.call(th.parentNode.children,function(x){x.classList.remove('asc','desc');x.removeAttribute('aria-sort');});
    th.classList.add(desc?'desc':'asc'); th.setAttribute('aria-sort',desc?'descending':'ascending');
    rows.map(function(r,i){var c=r.children[idx], s=c?(c.getAttribute('data-sort')||c.textContent.trim()):''; return {r:r,i:i,s:s,n:num(s)};})
      .sort(function(a,b){ if(a.n!==null&&b.n!==null&&a.n!==b.n) return desc?b.n-a.n:a.n-b.n; if(a.n!==null&&b.n===null) return -1; if(a.n===null&&b.n!==null) return 1; var c=a.s.localeCompare(b.s); return c?(desc?-c:c):a.i-b.i; })
      .forEach(function(d){ d.r.parentNode.appendChild(d.r); });
  });
  /* row filter (.tbl-filter[data-for=<table id>]) */
  document.addEventListener('input',function(ev){
    var f=ev.target; if(!f.classList||!f.classList.contains('tbl-filter')) return;
    var tb=document.getElementById(f.getAttribute('data-for')); if(!tb) return;
    var q=f.value.trim().toLowerCase();
    [].forEach.call(tb.querySelectorAll('tr'),function(r){ if(!r.querySelector('td')) return; r.hidden=q!==''&&r.textContent.toLowerCase().indexOf(q)<0; });
  });
})();
</script>
"""
)


def _page(title, body):
    return _PAGE.substitute(title=html.escape(title), style=_STYLE, body=body)


def _fmt_ts(epoch):
    if not epoch:
        return "-"
    try:
        return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(epoch))
    except (OSError, OverflowError, ValueError):
        return "-"


def _fmt_dur(seconds):
    if seconds is None:
        return "-"
    seconds = int(seconds)
    m, s = divmod(seconds, 60)
    h, m = divmod(m, 60)
    if h:
        return "%dh%02dm%02ds" % (h, m, s)
    if m:
        return "%dm%02ds" % (m, s)
    return "%ds" % (s,)


def _fmt_age(epoch, now=None):
    if not epoch:
        return "-"
    s = max(0, int((time.time() if now is None else now) - epoch))
    if s < 60:
        return "just now"
    if s < 3600:
        return "%d min ago" % (s // 60)
    if s < 2 * 86400:
        return "%d h ago" % (s // 3600)
    return "%d days ago" % (s // 86400)


def _badge(state):
    return '<span class="badge %s">%s</span>' % (
        html.escape(state or "unknown"),
        html.escape(state or "unknown"),
    )


def _fmt_params(params):
    """Compact human window string -- the same shape shown on the home-page
    fleet card, rendered from a run record's params dict (never a raw repr)."""
    if not params:
        return "-"
    g = params.get
    return "target_end=%s win_hours=%s weeks_back=%s top_n=%s step=%s%s" % (
        g("target_end", "-"),
        g("win_hours", "-"),
        g("weeks_back", "-"),
        g("top_n", "-"),
        g("step", "-"),
        g("step_unit", ""),
    )


def _db_severity(d):
    """Fleet-console severity for one parsed per-DB row: crit/warn/ok for a
    reachable DB (by its crit/warn counts), dead for an unreachable one."""
    if (d.get("status") or "").upper() != "OK":
        return "dead"
    try:
        crit = int(d.get("crit") or 0)
        warn = int(d.get("warn") or 0)
    except (TypeError, ValueError):
        return "ok"
    if crit > 0:
        return "crit"
    if warn > 0:
        return "warn"
    return "ok"


def _fleet_counts(databases):
    counts = {"crit": 0, "warn": 0, "ok": 0, "dead": 0}
    for d in databases or []:
        counts[_db_severity(d)] += 1
    return counts


def _count_pills(counts, order=(("crit", "crit"), ("warn", "warn"), ("ok", "ok"), ("dead", "down"))):
    out = [
        '<span class="pill %s">%d %s</span>' % (sev, counts.get(sev, 0), label)
        for sev, label in order
        if counts.get(sev, 0)
    ]
    return " ".join(out) or '<span class="pill z">no databases</span>'


def _report_link(report_path):
    if not report_path:
        return "-"
    filename = report_path.split("/", 1)[-1] if "/" in report_path else report_path
    return '<a href="/reports/%s">%s</a>' % (html.escape(filename, quote=True), html.escape(filename))


def _findings_short(findings):
    """'5 findings, 4 large' for a row of the run list, or ''."""
    if not findings:
        return ""
    n = findings["counts"]
    text = "%d finding%s" % (n["cards"], "" if n["cards"] == 1 else "s")
    if n["large"]:
        text += ", %d large" % n["large"]
    return '<br><span class="notes">%s</span>' % html.escape(text)


def _findings_card(findings):
    """The findings summary of a finished single run."""
    n = findings["counts"]
    out = ['<div class="card" id="findings"><h2>Findings</h2>']
    out.append(
        '<p class="muted">%s, DBID %s, window ending %s</p>'
        % (
            html.escape(findings["db_name"]),
            html.escape(str(findings["dbid"])),
            html.escape(findings["target_end"]),
        )
    )
    if not findings["cards"]:
        out.append("<p>No finding: nothing scored stood out.</p></div>")
        return "\n".join(out)
    pills = _count_pills(
        {"crit": n["large"], "warn": n["moderate"]}, order=(("crit", "large"), ("warn", "moderate"))
    )
    out.append('<div class="counts left">%s</div>' % pills)
    out.append('<table><tr><th>Finding</th><th>Severity</th><th class="num">Impact (AAS)</th></tr>')
    for c in findings["cards"]:
        sev = {"large": "crit", "moderate": "warn"}.get(c["severity"], "z")
        impact = "&ndash;" if c["impact_aas"] is None else "%.3f" % c["impact_aas"]
        out.append(
            '<tr><td>%s</td><td><span class="pill %s">%s</span></td><td class="num">%s</td></tr>'
            % (html.escape(c["label"]), sev, html.escape(c["severity"]), impact)
        )
    out.append("</table></div>")
    return "\n".join(out)


# (group, ((name, label, choices), ...)). Every parameter of a single run, in
# form order; test_single checks it against config.SINGLE_DEFAULTS.
_SINGLE_GROUPS = (
    (
        "Window",
        (
            ("target_end", "Window end (AUTO or YYYY-MM-DD HH:MM)", None),
            ("win_hours", "Window width, hours", None),
        ),
    ),
    (
        "Cadence",
        (
            ("weeks_back", "Number of prior windows", None),
            ("step", "Step between windows", None),
            ("step_unit", "Step unit", (("h", "hours"), ("d", "days"), ("w", "weeks"))),
        ),
    ),
    (
        "Content",
        (
            ("template", "Template", None),
            ("top_n", "Top N rows", None),
            ("sqlmon", "SQL Monitor section", (("Y", "on"), ("N", "off"))),
            ("profile_days", "Day profile, prior days (0 = off)", None),
            ("marker_file", "Marker file in the project (wins over markers)", None),
            ("markers", "Markers (YYYY-MM-DD HH:MM|label;;YYYY-MM-DD HH:MM|label)", None),
        ),
    ),
    (
        "Report",
        (
            (
                "report",
                "Report",
                (("explorer", "explorer: pick the comparison in the page"), ("classic", "classic: this one comparison")),
            ),
            ("history_days", "Days of AWR to load (explorer)", None),
        ),
    ),
    (
        "Look",
        (
            (
                "design",
                "Design (tidy: explorer only)",
                (("", "the report's own"),) + tuple((d, d) for d in config_mod.DESIGNS),
            ),
            ("echarts", "ECharts (.js file or URL, empty = CDN)", None),
        ),
    ),
    (
        "Advanced",
        (
            ("inst_num", "RAC instance (0 = all)", None),
            ("dbids", "AWR DBIDs, comma list (empty = automatic)", None),
        ),
    ),
)
_WIDE_FIELDS = frozenset(["markers"])


def db_url(alias):
    return "/db/" + urllib.parse.quote(alias, safe="")


def _single_field(name, label, choices, value, error):
    """One labelled control. `value` is shown as it was entered, also when it
    is wrong; `error` goes under it."""
    esc = html.escape(value, quote=True)
    attrs = 'name="%s"' % name
    if error:
        attrs += ' aria-invalid="true" aria-describedby="err-%s"' % name
    if choices:
        if value not in [v for v, _ in choices]:
            choices = ((value, value),) + tuple(choices)
        control = "<select %s>%s</select>" % (
            attrs,
            "".join(
                '<option value="%s"%s>%s</option>'
                % (html.escape(v, quote=True), " selected" if v == value else "", html.escape(text))
                for v, text in choices
            ),
        )
    else:
        control = '<input type="text" %s value="%s" autocomplete="off" spellcheck="false">' % (attrs, esc)
    note = ""
    if error:
        # The label already names the field.
        if error.startswith(name + " "):
            error = error[len(name) + 1 :]
        note = '<p class="field-error" id="err-%s">%s</p>' % (name, html.escape(error))
    return '<div class="field%s"><label>%s%s</label>%s</div>' % (
        " wide" if name in _WIDE_FIELDS else "",
        html.escape(label),
        control,
        note,
    )


def _single_form(alias, params, submit, errors=None):
    """The full run form, filled with `params`. It posts to the page of the
    database, which shows it again when a value is refused."""
    errors = errors or {}
    templates = tuple((t, t) for t in config_mod.list_templates())
    out = ['<form method="post" action="%s">' % html.escape(db_url(alias), quote=True)]
    for group, fields in _SINGLE_GROUPS:
        out.append('<fieldset class="group"><legend>%s</legend><div class="params">' % group)
        for name, label, choices in fields:
            value = params.get(name)
            value = config_mod.SINGLE_DEFAULTS[name] if value is None else str(value)
            out.append(
                _single_field(name, label, templates if name == "template" else choices, value, errors.get(name))
            )
        out.append("</div></fieldset>")
    out.append('<div class="run-actions"><button type="submit">%s</button></div></form>' % html.escape(submit))
    return "\n".join(out)


def _run_row(rec):
    alias = rec.get("alias") or "-"
    kind = rec.get("kind") or "-"
    label = kind if kind == "fleet" else "%s (%s)" % (kind, alias)
    return (
        "<tr>"
        '<td><a href="/runs/%s">%s</a></td>'
        "<td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td>"
        "</tr>"
    ) % (
        html.escape(rec["run_id"], quote=True),
        html.escape(rec["run_id"][:20]),
        html.escape(label),
        html.escape(rec.get("trigger") or "-"),
        _badge(rec.get("state")),
        _fmt_ts(rec.get("queued_at")),
        _fmt_dur(rec.get("duration_s")),
        _report_link(rec.get("report_path")) + _findings_short(rec.get("findings")),
    )


def _latest_detail_report(ctx, alias):
    """Server record first, then a glob fallback for pre-server history
    (files that predate this server ever running -- see plan section
    'Per-DB on-demand detail regen'). The glob checks both the current
    per-run-folder layout (awr_fleet_<ts>_run<id>/detail_<alias>.html) and
    the old flat layout (awr_fleet_detail_<alias>_run<id>.html) so history
    from before the folder layout still resolves."""
    best = None
    for rec in records.list_records(ctx.data_dir):
        if (
            rec.get("kind") == records.KIND_DETAIL
            and rec.get("alias") == alias
            and rec.get("state") == records.STATE_SUCCESS
            and rec.get("report_path")
        ):
            if best is None or (rec.get("started_at") or 0) > (best.get("started_at") or 0):
                best = rec
    if best:
        rp = best["report_path"]
        return rp.split("/", 1)[-1] if "/" in rp else rp
    try:
        candidates = list(ctx.reports_dir.glob("awr_fleet_*_run*/detail_%s.html" % alias))
        candidates += list(ctx.reports_dir.glob("awr_fleet_detail_%s_run*.html" % alias))
        candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    except OSError:
        candidates = []
    if not candidates:
        return None
    top = candidates[0]
    try:
        return str(top.relative_to(ctx.reports_dir))
    except ValueError:
        return top.name


def _latest_fleet_report(ctx):
    best = None
    for rec in records.list_records(ctx.data_dir):
        if rec.get("kind") == records.KIND_FLEET and rec.get("state") in (
            records.STATE_SUCCESS,
            records.STATE_PARTIAL,
        ) and rec.get("report_path"):
            if best is None or (rec.get("started_at") or 0) > (best.get("started_at") or 0):
                best = rec
    return best


def single_reports(ctx, recs):
    """The records of `recs` whose single-run report still exists."""
    return rerun.finished_reports(recs, ctx.reports_dir)


def _window_text(rec):
    """'2026-12-24 19:00 to 20:00'. AUTO shows the time the report resolved
    it to; without a findings block only the parameters are known."""
    params, findings = rec.get("params") or {}, rec.get("findings") or {}
    raw = findings.get("target_end") or params.get("target_end") or "-"
    hours = params.get("win_hours") or "-"
    try:
        end = datetime.datetime.strptime(raw[:16], "%Y-%m-%d %H:%M")
        start = end - datetime.timedelta(hours=float(hours))
    except (ValueError, OverflowError):
        return "%s, %s h" % (raw, hours)
    end_fmt = "%H:%M" if start.date() == end.date() else "%Y-%m-%d %H:%M"
    return "%s to %s" % (start.strftime("%Y-%m-%d %H:%M"), end.strftime(end_fmt))


def _cadence_text(params):
    """'4 prior weeks', or '4 prior windows, every 2 days'."""
    n, step = str(params.get("weeks_back") or "-"), str(params.get("step") or "-")
    unit = {"h": "hour", "d": "day", "w": "week"}.get(params.get("step_unit"), "?")
    if step == "1":
        return "%s prior %s%s" % (n, unit, "" if n == "1" else "s")
    return "%s prior window%s, every %s %ss" % (n, "" if n == "1" else "s", step, unit)


_SHOWN_ELSEWHERE = frozenset(["target_end", "win_hours", "weeks_back", "step", "step_unit"])


def _other_params(params):
    """The remaining parameters that differ from the built-in defaults: two
    reports of the same window are told apart by them."""
    out = []
    for name, default in config_mod.SINGLE_DEFAULTS.items():
        value = params.get(name, default)
        if name == "sqlmon" and value == "N":
            out.append("no SQL Monitor")
        elif name == "report":
            if value == "classic":
                out.append("classic report")
        elif name == "history_days" and params.get("report", "classic") != "explorer":
            pass
        elif name == "design":
            if value != config_mod.def_design(params.get("report", "classic")):
                out.append("design %s" % value)
        elif name not in _SHOWN_ELSEWHERE and value != default:
            out.append("%s %s" % (name, value if value != "" else "empty"))
    return ", ".join(out)


def _cards_cell(rec):
    """'2 large 1 moderate', then the first (heaviest) card."""
    findings = rec.get("findings")
    if not findings and rerun.is_explorer(rec):
        return '<span class="muted">explorer: scored in the page</span>'
    if not findings:
        return '<span class="muted">no summary in the report</span>'
    if not findings["cards"]:
        return '<span class="muted">no findings</span>'
    n = findings["counts"]
    pills = _count_pills(
        {"crit": n["large"], "warn": n["moderate"]}, order=(("crit", "large"), ("warn", "moderate"))
    )
    return '%s <span class="top-card">%s</span>' % (pills, html.escape(findings["cards"][0]["label"]))


def _run_again_form(rec):
    return (
        '<form class="inline" method="post" action="%s"><input type="hidden" name="from" value="%s">'
        '<button type="submit" class="link" title="Same parameters">run again</button></form>'
    ) % (html.escape(db_url(rec["alias"]), quote=True), html.escape(rec["run_id"], quote=True))


def _keep_form(rec, link=False):
    """The switch of the "keep" flag. `link`: for the list, which it returns to."""
    keep = bool(rec.get("keep"))
    return (
        '<form class="inline%s" method="post" action="/view/%s/keep"><input type="hidden" name="keep" value="%d">%s'
        '<button type="submit" class="%s" aria-pressed="%s" title="%s">%s</button></form>'
    ) % (
        "" if link else " seg",
        html.escape(rec["run_id"], quote=True),
        not keep,
        '<input type="hidden" name="back" value="db">' if link else "",
        "link" if link else "secondary",
        "true" if keep else "false",
        "Kept: never deleted by the retention. Click to undo" if keep else "Never delete this report by the retention",
        ("kept" if keep else "keep") if link else ("Kept" if keep else "Keep"),
    )


def _single_report_row(rec):
    params = rec.get("params") or {}
    other = _other_params(params)
    ended = rec.get("ended_at") or 0
    return (
        '<tr><td class="tnum"><a href="/runs/%s" title="Run details">%s</a></td><td class="cmp" title="%s">%s%s</td><td>%s</td>'
        '<td data-sort="%d" title="%s">%s</td>'
        '<td class="act"><a href="/view/%s">open</a> &nbsp; %s &nbsp; %s</td></tr>'
    ) % (
        html.escape(rec["run_id"], quote=True),
        html.escape(_window_text(rec)),
        html.escape(other, quote=True),
        html.escape(_cadence_text(params)),
        ' <span class="notes">%s</span>' % html.escape(other) if other else "",
        _cards_cell(rec),
        ended,
        _fmt_ts(ended),
        _fmt_age(ended),
        html.escape(rec["run_id"], quote=True),
        _run_again_form(rec),
        _keep_form(rec, link=True),
    )


def _presets_table(alias, active):
    url = html.escape(db_url(alias), quote=True)
    out = ['<div class="presets">']
    for key, (label, _values) in config_mod.SINGLE_PRESETS.items():
        out.append(
            '<div class="preset%s"><span class="name">%s</span>'
            '<a href="%s?preset=%s">Fill the form</a>'
            '<form class="inline" method="post" action="%s"><input type="hidden" name="preset" value="%s">'
            '<button type="submit" class="secondary">Run now</button></form></div>'
            % (" on" if key == active else "", html.escape(label), url, key, url, key)
        )
    out.append("</div>")
    return "\n".join(out)


def _fmt_span(seconds):
    """'15 min', '3 h', '4 days': the largest unit that fits."""
    if seconds < 2 * 3600:
        return "%d min" % (seconds // 60)
    if seconds < 2 * 86400:
        return "%d h" % (seconds // 3600)
    return "%d days" % (seconds // 86400)


def _repo_pulls(state):
    """What the last good pull says about a copy that is behind. Only what the
    reader's view shows: whether the source has newer snapshots is not in it."""
    if state["pulled"] is None:
        text = "By then no pull had finished without an error."
    elif not state["nothing_newer"]:
        text = "By then no pull had finished without an error since %s." % rerun.format_time(state["pulled"])
    else:
        text = "The last pull that worked ended %s and brought nothing newer%s." % (
            rerun.format_time(state["pulled"]),
            "; by then none had finished since, and one is due at least hourly" if state["overdue"] else "",
        )
    return text + " Compare with the source: repo/status.sql."


def _repo_note(ctx, alias, short=False):
    """'repository copy of PROD1, last pull 4 min ago' and what is wrong with
    it, as HTML. Empty for a database that is read directly, and while the
    calendar of the alias was never read. `short`: for the home page."""
    now = time.time()
    state = rerun.repo_state(snapcal.load(ctx.data_dir, alias), now)
    if state is None:
        return ""
    if state["pulled_at"] is None:
        pull = "nothing pulled yet"
    else:
        # An old calendar knows only the pulls up to then.
        which = ("" if state["fresh"] else "known ") + ("good " if state["error"] else "")
        pull = "last %spull %s" % (which, _fmt_age(state["pulled_at"], now))
    out = ["repository copy of %s, %s" % (html.escape(state["source"]), pull)]
    warnings = []  # (short text, full text)
    if state["error"]:
        warnings.append(("the last pull failed", "The last pull failed: %s" % state["error"]))
    if state["behind"]:
        lag = _fmt_span(state["lag_s"])
        warnings.append(
            (
                "newest snapshot %s old" % lag,
                "The newest snapshot ended %s, %s before the calendar was read; that is more than two snapshot "
                "intervals (%s each). %s"
                % (
                    rerun.format_time(state["snap_end"]),
                    lag,
                    _fmt_span(state["interval_s"]),
                    _repo_pulls(state),
                ),
            )
        )
    if short:
        out += [
            '<span class="repo-warn" title="%s">%s</span>' % (html.escape(full, quote=True), html.escape(text))
            for text, full in warnings
        ]
        return '<span class="repo muted">%s</span>' % "; ".join(out)
    if not state["fresh"]:
        out[0] += ' (<a href="%s#calendar">refresh the calendar</a> to see newer ones)' % html.escape(
            db_url(alias), quote=True
        )
    out = [out[0] + "."]
    out += ['<span class="repo-warn">%s</span>' % html.escape(full) for _text, full in warnings]
    return " ".join(out)


def _cal_level(ash, top):
    """0-5. Square root, so one very busy hour does not blank the others."""
    if not ash or not top:
        return 0
    return max(1, min(5, math.ceil(5 * math.sqrt(ash / top))))


def _plural(n, what):
    return "{:,} {}{}".format(n, what, "" if n == 1 else "s")


def _cal_grid(hours):
    """Newest day first. Only an hour with a snapshot is a button."""
    by_hour = {h[0]: h for h in hours}
    top = max(h[4] for h in hours)
    one = datetime.timedelta(hours=1)
    first, last = (datetime.datetime.strptime(hours[i][0][:10], "%Y-%m-%d") for i in (0, -1))
    out = ['<div class="cal"><div class="d h"><span></span>%s</div>' % "".join("<span>%02d</span>" % h for h in range(24))]
    day = last
    while day >= first:
        out.append('<div class="d"><span>%s</span>' % day.strftime("%a %Y-%m-%d"))
        for n in range(24):
            start = day + n * one
            end = start + one
            when = "%s %s to %s" % (day.strftime("%a %Y-%m-%d"), start.strftime("%H:%M"), end.strftime("%H:%M"))
            key = start.strftime("%Y-%m-%d %H")
            _h, snaps, restart, closed, ash = by_hour.get(key, (key, 0, 0, 0, 0))
            if not snaps:
                out.append('<span class="c" title="%s: no snapshot"></span>' % when)
                continue
            notes = [_plural(snaps, "snapshot"), _plural(ash, "ASH sample")]
            cls = "c l%d" % _cal_level(ash, top)
            if restart:
                cls += " r"
                notes.append("restart: a window over it is skipped")
            before = by_hour.get((start - one).strftime("%Y-%m-%d %H"))
            missing = [w for w, ok in (("start", before and before[3]), ("end", closed)) if not ok]
            if missing:
                cls += " g"
                notes.append("no snapshot at its %s: a 1-hour window may be skipped" % " and ".join(missing))
            # Not a tab stop: typing the time is the keyboard way.
            out.append(
                '<button type="button" tabindex="-1" class="%s" data-end="%s" title="%s: %s"></button>'
                % (cls, end.strftime("%Y-%m-%d %H:%M"), when, ", ".join(notes))
            )
        out.append("</div>")
        day -= datetime.timedelta(days=1)
    out.append("</div>")
    return "".join(out)


_CAL_KEY = (
    '<div class="cal-key"><span><i class="l1"></i><i class="l3"></i><i class="l5"></i> more ASH samples</span>'
    '<span><i class="r"></i> restart, a window over it is skipped</span>'
    '<span><i class="g"></i> no snapshot at its start or end</span>'
    '<span><i class="none"></i> blank: no snapshot, cannot be picked</span></div>'
)


def render_calendar(ctx, alias, recs=None):
    """The inside of #calendar. Everything it needs is in the cache: no
    calendar, or an old one, never keeps the form from working."""
    cal = snapcal.load(ctx.data_dir, alias)
    pending = ctx.run_manager.probe_pending(alias)
    if recs is None:
        recs = records.list_records(ctx.data_dir)
    probe = next(
        (
            r
            for r in recs
            if r.get("kind") == records.KIND_PROBE
            and r.get("alias") == alias
            and r.get("state") in records.TERMINAL_STATES
        ),
        None,
    )

    repo = _repo_note(ctx, alias)
    out = ['<p class="repo">%s</p>' % repo] if repo else []
    out.append('<div class="cal-head"%s>' % (" data-pending" if pending else ""))
    if cal is None:
        out.append("<span>No snapshot calendar yet. Type the window end below, or read the calendar.</span>")
    else:
        old = ""
        if snapcal.is_stale(cal):
            old = "Newer hours are missing until you refresh it; you can still type a time."
        if cal["params"] != snapcal.resolver_params(ctx.config.single.params):
            old = "The [single] defaults have changed since; refresh it."
        out.append(
            '<span>Hours with AWR snapshots, <span title="database time %s">read %s</span>. Click one to end the window there.%s</span>'
            % (
                html.escape(cal["db_now"], quote=True),
                _fmt_age(cal["taken_at"]),
                ' <span class="cal-old">%s</span>' % old if old else "",
            )
        )
    if pending:
        out.append('<span class="muted" role="status">Reading the calendar&hellip;</span>')
    out.append(
        '<form method="post" action="/api/probe/run"><input type="hidden" name="alias" value="%s">'
        '<button type="submit" class="secondary"%s>%s</button></form></div>'
        % (
            html.escape(alias, quote=True),
            " disabled" if pending else "",
            "Read calendar" if cal is None else "Refresh",
        )
    )
    if probe and probe["state"] == records.STATE_FAILED and (probe.get("ended_at") or 0) > (cal or {}).get("taken_at", 0):
        text = probe.get("error") or ""
        line = next((l for l in text.splitlines() if l.startswith(("ORA-", "SP2-", "TNS-"))), text.split("\n")[0])
        out.append(
            '<p class="field-error">The last read failed: %s <a href="/runs/%s">Log</a></p>'
            % (html.escape(line), html.escape(probe["run_id"], quote=True))
        )
    if cal is not None:
        if any(h[1] for h in cal["hours"]):
            out.append(_cal_grid(cal["hours"]))
            out.append(_CAL_KEY)
        else:
            out.append('<p class="muted">The database has no AWR snapshot in this period.</p>')
        skipped = "; not used: %s" % cal["dbid_skipped"].replace(",", ", ") if cal["dbid_skipped"] else ""
        out.append(
            '<p class="notes">AWR DBID %s%s. Database time. Chosen as for a report with the default parameters.</p>'
            % (html.escape(cal["dbid_list"].replace(",", ", ")), html.escape(skipped))
        )
    return "".join(out)


_CAL_JS = """
<script>
(function(){
  var box = document.getElementById('calendar'), url = box.getAttribute('data-url');
  var field = document.querySelector('#run input[name=target_end]');
  function mark(){
    [].forEach.call(box.querySelectorAll('[aria-pressed]'), function(c){ c.removeAttribute('aria-pressed'); });
    var c = box.querySelector('[data-end="' + CSS.escape(field.value.trim()) + '"]');
    if (c) c.setAttribute('aria-pressed', 'true');
  }
  function load(){
    fetch(url).then(function(r){ if (!r.ok) throw 0; return r.text(); }).then(function(t){
      var grid = box.querySelector('.cal'), top = grid ? grid.scrollTop : 0;
      box.innerHTML = t;
      grid = box.querySelector('.cal');
      if (grid) grid.scrollTop = top;
      mark();
      poll();
    }).catch(function(){ setTimeout(load, 3000); });
  }
  function poll(){ if (box.querySelector('[data-pending]')) setTimeout(load, 1500); }
  box.addEventListener('click', function(ev){
    var c = ev.target.closest('[data-end]');
    if (c) { field.value = c.getAttribute('data-end'); mark(); }
  });
  /* a refresh in place keeps what is typed into the form */
  box.addEventListener('submit', function(ev){
    ev.preventDefault();
    fetch('/api/probe/run', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({alias:ev.target.elements.alias.value})}).then(load, load);
  });
  field.addEventListener('input', mark);
  mark();
  poll();
})();
</script>
"""


def render_db(ctx, alias, params=None, errors=None, message=None, preset=None):
    """The page of one database. `params` fills the form (the [single]
    defaults when None), `errors` maps a parameter to its message."""
    values = dict(ctx.config.single.params)
    if preset:
        values.update(config_mod.SINGLE_PRESETS[preset][1])
    values.update({k: v for k, v in (params or {}).items() if k in values and v is not None})
    all_recs = records.list_records(ctx.data_dir)
    recs = [r for r in all_recs if r.get("kind") == records.KIND_SINGLE and r.get("alias") == alias]

    parts = ['<h2 class="pagehead">%s</h2>' % html.escape(alias)]
    if message:
        parts.append('<div class="error-banner" role="alert">%s</div>' % html.escape(message))

    pending = [r for r in recs if r.get("state") in (records.STATE_QUEUED, records.STATE_RUNNING)]
    if pending:
        parts.append('<div class="card"><h2>In progress</h2><table>')
        for r in reversed(pending):
            parts.append(
                '<tr><td>%s</td><td class="tnum">%s</td><td>%s</td><td class="act"><a href="/view/%s">open</a></td></tr>'
                % (
                    _badge(r["state"]),
                    html.escape(_window_text(r)),
                    html.escape(_cadence_text(r.get("params") or {})),
                    html.escape(r["run_id"], quote=True),
                )
            )
        parts.append("</table></div>")

    parts.append(
        '<div class="card"><h2>Presets</h2>%s'
        '<p class="notes">A preset sets only what its name says; the rest comes from [single] in server.conf.</p></div>'
        % _presets_table(alias, preset)
    )
    parts.append(
        '<div class="card" id="run"><h2>New report</h2><div id="calendar" data-url="%s/calendar">%s</div>%s</div>%s'
        % (
            html.escape(db_url(alias), quote=True),
            render_calendar(ctx, alias, all_recs),
            _single_form(alias, values, "Run report", errors),
            _CAL_JS,
        )
    )

    reports = single_reports(ctx, recs)
    parts.append('<div class="card" id="reports"><h2>Reports (%d)</h2>' % len(reports))
    if reports:
        parts.append(
            '<table class="reports"><tr><th>Window</th><th>Compared with</th><th>Findings</th><th>Age</th><th></th></tr>'
        )
        parts.extend(_single_report_row(r) for r in reports)
        parts.append("</table>")
    else:
        parts.append('<p class="muted">No report yet.</p>')
    parts.append("</div>")
    return _page("%s - AWR Fleet Server" % alias, "\n".join(parts))


def render_error(message):
    return _page("Error - AWR Fleet Server", '<div class="error-banner" role="alert">%s</div>' % html.escape(message))


def _latest_single_cell(rec):
    if rec is None:
        return "-"
    return '<a href="/view/%s">%s</a> <span class="notes">%s</span><br>%s' % (
        html.escape(rec["run_id"], quote=True),
        html.escape(_window_text(rec)),
        _fmt_age(rec.get("ended_at")),
        _cards_cell(rec),
    )


def render_home(ctx, error=None):
    parts = []
    if error:
        parts.append('<div class="error-banner">%s</div>' % html.escape(error))

    sched = ctx.scheduler.status() if ctx.scheduler else {"enabled": False}
    latest = _latest_fleet_report(ctx)
    latest_dbs = (latest or {}).get("databases") or []
    sev_by_alias = {d.get("alias"): _db_severity(d) for d in latest_dbs}

    parts.append('<div class="card">')
    parts.append("<h2>Fleet</h2>")
    if latest:
        parts.append('<div class="latest">')
        parts.append('<span class="rlink">%s</span>' % _report_link(latest["report_path"]))
        parts.append('<span class="ts">%s</span>' % _fmt_ts(latest.get("ended_at")))
        if latest_dbs:
            parts.append('<span class="counts">%s</span>' % _count_pills(_fleet_counts(latest_dbs)))
        parts.append("</div>")
    else:
        parts.append('<p class="muted">No successful fleet run yet.</p>')

    parts.append('<div class="kv" style="margin-top:12px">')
    if sched.get("enabled"):
        parts.append(
            '<div class="k">Next run</div><div>%s <span class="muted">(mode=%s)</span></div>'
            % (html.escape(sched.get("next_fire") or "-"), html.escape(sched.get("mode") or "-"))
        )
    else:
        parts.append('<div class="k">Scheduler</div><div class="muted">disabled</div>')
    fp = ctx.config.fleet
    parts.append(
        '<div class="k">Window</div><div class="tnum">%s</div>'
        % html.escape(
            _fmt_params(
                {
                    "target_end": fp.target_end,
                    "win_hours": fp.win_hours,
                    "weeks_back": fp.weeks_back,
                    "top_n": fp.top_n,
                    "step": fp.step,
                    "step_unit": fp.step_unit,
                }
            )
        )
    )
    parts.append("</div>")
    parts.append(
        '<div class="run-actions"><form class="inline" method="post" action="/api/fleet/run">'
        '<button type="submit">Run fleet now</button></form></div>'
    )
    parts.append("</div>")

    parts.append('<div class="card"><h2>Databases</h2>')
    try:
        entries = fleetconf.parse_fleet_conf(ctx.config.fleet.conf_path)
    except fleetconf.FleetConfError as exc:
        parts.append('<div class="error-banner">Could not read fleet.conf: %s</div>' % html.escape(str(exc)))
        entries = {}
    if entries:
        latest_single = {}
        for rec in single_reports(ctx, records.list_records(ctx.data_dir)):  # newest first
            latest_single.setdefault(rec.get("alias"), rec)
        parts.append(
            "<table><tr><th>Alias</th><th>Fleet</th><th>Latest report</th><th>Detail</th>"
            "<th>Latest detail report</th><th></th></tr>"
        )
        _sev_word = {"crit": "crit", "warn": "warn", "ok": "ok", "dead": "down"}
        for alias, entry in entries.items():
            latest_detail = _latest_detail_report(ctx, alias)
            sev = sev_by_alias.get(alias)
            if sev:
                status_cell = '<span class="pill %s">%s</span>' % (sev, _sev_word[sev])
            else:
                status_cell = '<span class="muted">&ndash;</span>'
            parts.append(
                '<tr><td class="alias"><a href="%s">%s</a>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td>'
                '<td class="act"><form class="inline" method="post" action="/api/single/run">'
                '<input type="hidden" name="alias" value="%s">'
                '<button type="submit" title="Single-database report with the [single] defaults">Run report</button>'
                '</form> <form class="inline" method="post" action="/api/detail/run">'
                '<input type="hidden" name="alias" value="%s">'
                '<button type="submit" class="secondary">Regen detail</button></form></td></tr>'
                % (
                    html.escape(db_url(alias), quote=True),
                    html.escape(alias),
                    _repo_note(ctx, alias, short=True),
                    status_cell,
                    _latest_single_cell(latest_single.get(alias)),
                    "yes" if entry.detail else "no",
                    _report_link("reports/" + latest_detail) if latest_detail else "-",
                    html.escape(alias, quote=True),
                    html.escape(alias, quote=True),
                )
            )
        parts.append("</table>")
    parts.append("</div>")

    parts.append('<div class="card"><h2>Recent runs</h2>')
    recs = records.list_records(ctx.data_dir)[:10]
    if recs:
        parts.append(
            "<table><tr><th>Run</th><th>Kind</th><th>Trigger</th><th>State</th>"
            "<th>Queued</th><th>Duration</th><th>Report</th></tr>"
        )
        parts.extend(_run_row(r) for r in recs)
        parts.append("</table>")
    else:
        parts.append('<p class="muted">No runs yet.</p>')
    parts.append('<p><a href="/runs">Full run history &rarr;</a></p>')
    parts.append("</div>")

    return _page("AWR Fleet Server", "\n".join(parts))


def render_runs(ctx):
    recs = records.list_records(ctx.data_dir)
    parts = ['<div class="card"><h2>Run history (%d)</h2>' % len(recs)]
    if recs:
        parts.append(
            '<input type="search" class="tbl-filter" data-for="runs-table" '
            'placeholder="Filter runs&#8230;" aria-label="Filter run history rows">'
        )
        parts.append(
            '<table id="runs-table"><tr><th>Run</th><th>Kind</th><th>Trigger</th><th>State</th>'
            "<th>Queued</th><th>Duration</th><th>Report</th></tr>"
        )
        parts.extend(_run_row(r) for r in recs)
        parts.append("</table>")
    else:
        parts.append('<p class="muted">No runs yet.</p>')
    parts.append("</div>")
    return _page("Run history - AWR Fleet Server", "\n".join(parts))


def _db_rows(databases):
    if not databases:
        return '<p class="muted">No per-database rows parsed yet.</p>'
    out = [
        '<table><tr><th>Alias</th><th>Status</th><th class="num">Score</th>'
        '<th class="num">Crit</th><th class="num">Warn</th><th>Detail</th><th>Notes</th></tr>'
    ]
    for d in databases:
        sev = _db_severity(d)
        status_cell = '<span class="pill %s">%s</span>' % (sev, html.escape(d.get("status") or "-"))
        if (d.get("status") or "").upper() == "OK":
            score = html.escape(str(d.get("score")))
            crit = html.escape(str(d.get("crit")))
            warn = html.escape(str(d.get("warn")))
            notes = "suppressed=%s topsql_n=%s topsql_pts=%s" % (
                html.escape(str(d.get("suppressed"))),
                html.escape(str(d.get("topsql_n"))),
                html.escape(str(d.get("topsql_pts"))),
            )
        else:
            score = "rc=%s" % html.escape(str(d.get("rc")))
            crit = warn = "&ndash;"
            notes = html.escape(d.get("reason") or "")
        out.append(
            '<tr><td class="alias">%s</td><td>%s</td><td class="num">%s</td>'
            '<td class="num">%s</td><td class="num">%s</td><td>%s</td><td class="notes">%s</td></tr>'
            % (
                html.escape(d.get("alias") or "-"),
                status_cell,
                score,
                crit,
                warn,
                html.escape(d.get("detail") or "-"),
                notes,
            )
        )
    out.append("</table>")
    return "\n".join(out)


def _alias_note(rec):
    alias = rec.get("alias")
    if not alias:
        return ""
    text = html.escape(alias)
    if rec.get("kind") in (records.KIND_SINGLE, records.KIND_PROBE):
        text = '<a href="%s">%s</a>' % (html.escape(db_url(alias), quote=True), text)
    return " (alias %s)" % text


# Follows the log of a queued or running run and loads the page again when it
# has ended. Needs #logbox and #state.
_LIVE_LOG_JS = """
<script>
(function(){
  var runId = %s;
  var offset = 0;
  var logbox = document.getElementById('logbox');
  function tick(){
    fetch('/api/runs/' + runId + '/log?offset=' + offset)
      .then(function(r){
        var eof = r.headers.get('X-Log-EOF') === '1';
        var newOffset = r.headers.get('X-Log-Offset');
        return r.text().then(function(t){ return {t:t, eof:eof, newOffset:newOffset}; });
      })
      .then(function(res){
        if (res.t) { logbox.textContent += res.t; logbox.scrollTop = logbox.scrollHeight; }
        if (res.newOffset) { offset = parseInt(res.newOffset, 10); }
        return fetch('/api/runs/' + runId).then(function(r){ return r.json(); });
      })
      .then(function(rec){
        document.getElementById('state').outerHTML =
          '<span class="badge ' + rec.state + '" id="state">' + rec.state + '</span>';
        if (rec.state !== 'queued' && rec.state !== 'running') {
          location.reload();
        } else {
          setTimeout(tick, 3000);
        }
      })
      .catch(function(){ setTimeout(tick, 3000); });
  }
  tick();
})();
</script>
"""


def render_run_detail(ctx, rec):
    run_id = rec["run_id"]
    live = rec.get("state") in (records.STATE_QUEUED, records.STATE_RUNNING)

    parts = ['<div class="card"><h2>Run %s</h2>' % html.escape(run_id)]
    parts.append('<div class="kv">')
    parts.append('<div class="k">State</div><div id="state">%s</div>' % _badge(rec.get("state")))
    parts.append("<div class=\"k\">Kind</div><div>%s%s</div>" % (
        html.escape(rec.get("kind") or "-"),
        _alias_note(rec),
    ))
    parts.append('<div class="k">Trigger</div><div>%s</div>' % html.escape(rec.get("trigger") or "-"))
    parts.append('<div class="k">Queued</div><div>%s</div>' % _fmt_ts(rec.get("queued_at")))
    parts.append('<div class="k">Started</div><div>%s</div>' % _fmt_ts(rec.get("started_at")))
    parts.append('<div class="k">Ended</div><div id="ended">%s</div>' % _fmt_ts(rec.get("ended_at")))
    parts.append('<div class="k">Duration</div><div id="duration">%s</div>' % _fmt_dur(rec.get("duration_s")))
    parts.append('<div class="k">Exit code</div><div class="tnum">%s</div>' % html.escape(str(rec.get("exit_code"))))
    if rec.get("kind") != records.KIND_PROBE:
        parts.append('<div class="k">Window</div><div class="tnum">%s</div>' % html.escape(_fmt_params(rec.get("params"))))
        report = _report_link(rec.get("report_path"))
        if rec.get("kind") == records.KIND_SINGLE:
            report = '<a href="/view/%s">open with the toolbar</a> &nbsp; raw file: %s' % (
                html.escape(run_id, quote=True), report
            )
        parts.append('<div class="k">Report</div><div id="report">%s</div>' % report)
    if rec.get("workdir"):
        parts.append(
            '<div class="k">Workdir</div><div><code>%s</code> '
            '<span class="muted">(kept on disk)</span></div>' % html.escape(rec["workdir"])
        )
    parts.append("</div>")

    if rec.get("warnings"):
        parts.append('<div class="error-banner">%s</div>' % "<br>".join(html.escape(w) for w in rec["warnings"]))
    if rec.get("error"):
        parts.append('<pre class="log">%s</pre>' % html.escape(rec["error"]))

    parts.append("</div>")

    if rec.get("kind") == records.KIND_SINGLE:
        if rec.get("findings"):
            parts.append(_findings_card(rec["findings"]))
        parts.append(
            '<div class="card" id="parameters"><h2>Parameters</h2>%s</div>'
            % _single_form(rec.get("alias") or "", rec.get("params") or {}, "Run again")
        )
    elif rec.get("kind") != records.KIND_PROBE:
        parts.append(
            '<div class="card"><h2>Databases</h2><div id="databases">%s</div></div>'
            % _db_rows(rec.get("databases"))
        )

    parts.append('<div class="card"><h2>Log</h2><pre class="log" id="logbox"></pre></div>')

    if live:
        parts.append(_LIVE_LOG_JS % json.dumps(run_id))
    else:
        parts.append(
            """
<script>
fetch('/api/runs/%s/log').then(function(r){return r.text();}).then(function(t){
  document.getElementById('logbox').textContent = t;
});
</script>
"""
            % json.dumps(run_id)[1:-1]
        )

    return _page("Run %s - AWR Fleet Server" % run_id, "\n".join(parts))


_VIEW_PAGE = Template(
    r"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>$title</title>
<style>$style</style></head>
<body class="view">
<script>
/* The report has the light/dark switch; it stores the choice, this follows. */
(function(){
  function sync(){
    var s=null; try{ s=localStorage.getItem('awr-theme'); }catch(e){}
    document.body.classList.toggle('dark', s ? s==='dark' : matchMedia('(prefers-color-scheme: dark)').matches);
  }
  sync();
  addEventListener('storage', sync);
})();
</script>
$body
</body></html>
"""
)


def _seg(label, buttons):
    """One group of toolbar buttons: (action, text, title, current, why it
    cannot be used or None)."""
    out = ['<div class="set">%s<span class="seg">' % html.escape(label)]
    for action, text, title, current, blocked in buttons:
        out.append(
            '<button type="submit" class="secondary" name="action" value="%s" title="%s"%s%s>%s</button>'
            % (
                action,
                html.escape(blocked or title, quote=True),
                "" if current is None else ' aria-pressed="%s"' % ("true" if current else "false"),
                " disabled" if current or blocked else "",
                html.escape(text),
            )
        )
    out.append("</span></div>")
    return "".join(out)


def _toolbar(ctx, rec):
    """Each button posts one change of the parameters of `rec`."""
    params = rec["params"]

    def shift(action, text, direction):
        try:
            end = rerun.shifted_end(rec, direction)
        except rerun.ChangeError as exc:
            return (action, text, "", None, str(exc).capitalize())
        blocked = None
        if direction > 0 and end > ctx.run_manager.db_now(rec["alias"]):
            blocked = "The next window has not ended yet"
        return (action, text, "Window ending %s" % rerun.format_time(end), None, blocked)

    weeks = int(params["weeks_back"])
    cadence = params["step_unit"] if params["step"] == "1" else ""
    explorer = rerun.is_explorer(rec)
    report = "explorer" if explorer else "classic"
    look = (
        _seg(
            "SQL Monitor",
            [
                ("sqlmon-" + text, text.capitalize(), "SQL Monitor section " + text, params["sqlmon"] == value, None)
                for text, value in (("on", "Y"), ("off", "N"))
            ],
        ),
        _seg(
            "Design",
            [
                (
                    "design-" + d,
                    d.capitalize(),
                    "The %s design" % d,
                    params["design"] == d,
                    None if config_mod.design_fits(d, report) else "Tidy is a look of the explorer report",
                )
                for d in config_mod.DESIGNS
            ],
        ),
        _seg(
            "Report",
            (
                (
                    "report-explorer",
                    "Explorer",
                    "Load %s days of AWR and pick the comparison in the page" % params.get("history_days", "58"),
                    explorer,
                    None,
                ),
                ("report-classic", "Classic", "This one comparison, scored in the database", not explorer, None),
            ),
        ),
    )
    if explorer:
        # The page itself picks other hours, days and cadences.
        return (
            '<form method="post" action="/view/%s" class="row">%s%s<span class="muted">Other hours or days: '
            "&ldquo;Change&rdquo; at the top of the page, without a new run.</span></form>"
        ) % (
            html.escape(rec["run_id"], quote=True),
            "".join(look),
            _seg("", (("again", "Run again", "Load the AWR history again: same parameters", None, None),)),
        )
    return '<form method="post" action="/view/%s" class="row">%s</form>' % (
        html.escape(rec["run_id"], quote=True),
        "".join(
            (
                _seg("Window", (shift("earlier", "Earlier", -1), shift("later", "Later", 1))),
                _seg(
                    "History",
                    (
                        (
                            "less",
                            "Less",
                            _plural(max(1, weeks // 2), "prior window"),
                            None,
                            "One prior window is the least" if weeks == 1 else None,
                        ),
                        ("more", "More", _plural(weeks * 2, "prior window"), None, None),
                    ),
                ),
                _seg(
                    "Cadence",
                    [
                        (action, action.capitalize(), "Compare with the same window of prior %s" % unit, key == cadence, None)
                        for action, unit, key in (("hourly", "hours", "h"), ("daily", "days", "d"), ("weekly", "weeks", "w"))
                    ],
                ),
            )
            + look
            + (_seg("", (("again", "Run again", "Make this report again: same window, same parameters", None, None),)),)
        ),
    )


def render_view(ctx, rec, reused=False, message=None):
    """/view/<run_id> of a single run: the toolbar, and below it the report,
    or the log while there is none."""
    run_id, alias, params = rec["run_id"], rec.get("alias") or "-", rec.get("params") or {}
    url_id = html.escape(run_id, quote=True)
    live = rec.get("state") in (records.STATE_QUEUED, records.STATE_RUNNING)
    has_report = bool(single_reports(ctx, [rec]))
    window = _window_text(rec)

    end = ['<span id="state">%s</span>' % _badge(rec.get("state"))] if not has_report else []
    if has_report:
        end.append('<span class="muted" title="%s">%s</span>' % (_fmt_ts(rec.get("ended_at")), _fmt_age(rec.get("ended_at"))))
    end.append('<a href="/runs/%s#parameters" title="Change anything else">All parameters</a>' % url_id)
    if has_report:
        end.append('<a href="/reports/%s">Raw file</a>' % html.escape(rec["report_path"][len("reports/") :], quote=True))
    if has_report or rec.get("keep"):
        end.append(_keep_form(rec))

    other = _other_params(params)
    out = ['<header class="bar"><div class="row"><a href="/">Home</a>']
    out.append(
        '<h1><a href="%s">%s</a> &nbsp; <span class="tnum">%s</span></h1><span>vs %s%s</span><span class="end">%s</span></div>'
        % (
            html.escape(db_url(alias), quote=True),
            html.escape(alias),
            html.escape(window),
            html.escape(_cadence_text(params)),
            ' <span class="notes">%s</span>' % html.escape(other) if other else "",
            "".join(end),
        )
    )
    out.append(_toolbar(ctx, rec))
    repo = _repo_note(ctx, alias)
    if repo:
        out.append('<div class="row"><span class="repo">%s</span></div>' % repo)
    if message:
        out.append('<div class="row"><div class="error-banner" role="alert">%s</div></div>' % html.escape(message))
    if reused and has_report:
        out.append(
            '<form method="post" action="/view/%s" class="row"><div class="note" role="status">This report was already there. '
            '<button type="submit" class="link" name="action" value="again">Run anyway</button></div></form>' % url_id
        )
    asked, shown = params.get("target_end"), rerun.window_end(rec)
    if asked != "AUTO" and shown and rerun.format_time(shown) != asked:
        out.append(
            '<div class="row"><div class="note">Asked for a window ending %s: no snapshot there, so the report ends at the last one before.</div></div>'
            % html.escape(str(asked))
        )
    out.append("</header>")

    if has_report:
        out.append(
            '<iframe src="/reports/%s" title="Report"></iframe>'
            % html.escape(rec["report_path"][len("reports/") :], quote=True)
        )
    else:
        out.append('<main class="wait">')
        if live:
            out.append('<p class="muted">The report opens here when it is done.</p>')
        elif rec.get("state") == records.STATE_SUCCESS:
            out.append("<p>The report file was deleted. &ldquo;Run again&rdquo; makes it again.</p>")
        for w in rec.get("warnings") or []:
            out.append('<div class="error-banner">%s</div>' % html.escape(w))
        if live:
            out.append('<pre class="log" id="logbox"></pre>%s' % (_LIVE_LOG_JS % json.dumps(run_id)))
        elif rec.get("error"):
            out.append('<pre class="log">%s</pre><p><a href="/runs/%s">Full log</a></p>' % (html.escape(rec["error"]), url_id))
        out.append("</main>")
    return _VIEW_PAGE.substitute(title=html.escape("%s %s" % (alias, window)), style=_STYLE, body="\n".join(out))
