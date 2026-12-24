# AWR Fleet Server

A small hosted wrapper around `run_awr_fleet.sh` and `run_awr_trend.sh`: it
runs the fleet report on a schedule and on demand, runs single-database
reports on demand, serves the generated HTML, and keeps a run history with
live log tails. Pure Python 3.9+ stdlib -- nothing to `pip
install`, no build step. It **edits no generator file**: reports come only
from the wrappers at the repo root. It owns one SQL file, `sql/probe.sql`, a
read-only query for the snapshot calendar (see CONTRIBUTING.md, "Ground rules").

## Quick start

```bash
cp server/server.conf.example server/server.conf
# edit server/server.conf: point [fleet] conf_path at your real fleet.conf,
# set the window/cadence params, optionally enable [schedule].
python3 server/awrserve.py -c server/server.conf
```

Then open `http://127.0.0.1:8765/` (or whatever `[server] port` you set).

## What it does

- **On demand**: the "Run fleet now" button (or `POST /api/fleet/run`)
  enqueues a fleet run; a "Regenerate detail" button per database enqueues
  a single-DB detailed report for that alias.
- **One database, on demand**: the page of a database (`/db/<alias>`) or
  `POST /api/single/run` runs `run_awr_trend.sh` for one alias; see "Single-database runs" below.
- **Snapshot calendar**: the page of a database shows which hours have AWR
  snapshots; see "Snapshot calendar" below.
- **On a schedule**: `[schedule]` in `server.conf` can fire a fleet run
  daily at fixed times, or every N hours.
- **History**: every run (fleet, per-DB detail or single) gets a record with
  state, timing, per-database rows parsed from the wrapper's own summary
  output, and a captured log. `/runs` lists them; `/runs/<id>` shows one,
  with a live tail while it's running.
- **Serving reports**: `/reports/<file>` serves anything already inside
  `reports/` under a strict allowlist -- it never generates or modifies
  report content itself. Current wrapper versions (v0.4.0+) write every
  run's artifacts into one folder, `reports/awr_fleet_<ts>_run<id>/`
  (`index.html` + one `detail_<alias>.html` per detail-flagged DB), so the
  allowlist accepts a bare filename OR exactly one such folder segment
  ahead of it -- e.g. `/reports/awr_fleet_202607231200_run123/index.html`.
  An older flat report file directly under `reports/` still serves exactly
  as before.

## Single-database runs

Click a database on the home page to open `/db/<alias>`:

- **New report**: a form with every parameter, filled with the `[single]`
  defaults of `server.conf`. A wrong value is explained under its field and
  nothing starts; an empty field takes the default where empty has no meaning
  of its own.
- **Presets**: "Last hour vs 4 prior weeks", "Last hour vs the 24 hours
  before", "Same hour, 7 prior days", "Fast (no SQL Monitor)". "Fill the form"
  puts the preset and the defaults in the form, "Run now" starts it at once.
- **Reports**: one line per report of that database that still exists: window,
  what it was compared with, findings (large, moderate, top card), age, "open"
  and "run again". "Run again" repeats the parameters, so `AUTO` then means the
  current last hour. The window links to the run page.

The home page shows each database's latest report next to its fleet result;
"Run report" there starts one with the defaults. The run page shows the live
log, the link to the report, its findings and the same form, filled with the
values of that run: change one and press "Run again".

The same from a script; leave out what should take the default:

```bash
curl -s -H 'Content-Type: application/json' \
  -d '{"alias":"prod1","target_end":"2026-04-15 09:00","step":1,"step_unit":"h","sqlmon":"N"}' \
  http://127.0.0.1:8765/api/single/run
# {"run_id": "1766600000000-0a1b2c3d", "state": "queued"}
curl -s http://127.0.0.1:8765/api/runs/1766600000000-0a1b2c3d
```

| Parameter | Value |
|---|---|
| `alias` | required; an alias of `fleet.conf` |
| `target_end` | `AUTO` or `YYYY-MM-DD HH:MM` |
| `win_hours`, `step` | positive number |
| `weeks_back`, `top_n` | positive whole number |
| `step_unit` | `h`, `d`, `w` |
| `inst_num`, `profile_days` | 0 or a positive whole number |
| `template` | a directory under `sql/lib/templates/`, except `fleet` |
| `dbids` | empty, or a comma list of DBIDs |
| `sqlmon` | `Y` / `N` |
| `design` | `classic`, `quiet`, `dashboard` |
| `markers` | `YYYY-MM-DD HH:MM\|label;;...`; no `< > & " ' ~ \` in a label |
| `marker_file` | a file inside the project directory with only comments and `@@sql/lib/marker` lines |
| `echarts` | a `.js` file inside the project directory, an http(s) URL, or empty (CDN) |

- Answers: 202 with the run id; 400 for a bad or unknown parameter (the
  message names it); 404 for an unknown alias; 409 when the same alias with
  the same parameters is already queued or running. A form post gets a
  redirect instead.
- SQL*Plus takes at most 240 bytes per value and silently uses the default
  for a longer one, so the server refuses it. Put many markers in a
  `marker_file`.
- `debug` is always `Y`: its progress lines are the live log. `ARCHIVE` is
  always off. `[env]` applies to `run_awr_fleet.sh` only.
- After a successful run the record (`/api/runs/<id>`) holds `findings`, read
  from the report's `awr-findings` block (schema 1): database name, DBID,
  resolved `target_end`, card counts, and each card's label, severity and
  impact. It is `null` when the block is missing or not schema 1.
- The wrapper passes the connect string to `sqlplus` as an argument, so a
  password is visible in `ps` on the server's host while a run is active, as
  it is for a run from the shell. A wallet alias (`/@svc`) avoids that.

## Snapshot calendar

The form of `/db/<alias>` starts with a grid, one row per day and one cell per
hour, newest day first. Click a cell and `target_end` becomes the end of that
hour.

- **Blank**: no snapshot, cannot be picked. A snapshot counts for the hour it
  closes: the one taken at 10:00:18 belongs to 09:00 to 10:00.
- **Shade**: number of ASH samples. **Red bar**: the first snapshot after a
  restart; a window over it is skipped. **Dashed**: no snapshot at the start or
  the end of the hour, so a 1-hour window may be skipped. Hover a cell for the
  numbers.
- Press "Read calendar" / "Refresh" to read it; nothing reads it by itself. The
  page always says how old it is, and warns after a day. Without a calendar, or
  with an old one, type the time as before.
- The line below the grid names the AWR DBID it shows. It is chosen by
  `sql/lib/dbid_resolve.sql`, the file the report uses, with the `[single]`
  defaults. A run with another `dbids`, `inst_num`, cadence or a much older
  `target_end` can read another history when a PDB sees two.
- Times are database time.

`server/sql/probe.sql` is the only SQL the server owns. It only selects, from
`DBA_HIST_SNAPSHOT` and `DBA_HIST_ACTIVE_SESS_HISTORY` (and `V$DATABASE`), so it
needs no grant the report does not need. The server runs it with `sqlplus`
from its `PATH` and hands over the connect string on standard input, so it does
not show in `ps`. The result is cached in `server/data/calendar/<alias>.json`.

A read is a job of kind `probe` in the same queue (`POST /api/probe/run` with
`alias`; 202, 404 or 409), limited by `[calendar] max_run_minutes`. A report
never waits for it: waiting reports go first, and one that arrives during a
read stops the read, which starts again afterwards. Of the finished reads only
the newest record per database is kept; they do not count towards
`keep_run_records`.

## How it runs the wrapper

Exactly one job runs at a time (a single worker thread pulling off a
queue), so it never launches two `sqlplus` fleets concurrently against your
databases. A second manual request while one is already queued/running is
rejected (409); a scheduled tick that lands on a busy queue is recorded as
a visible "skipped" run instead of erroring.

Every run's combined stdout+stderr is captured to
`server/data/runs/<run_id>.log`; the server parses the wrapper's own
per-database summary lines and `Report:` line out of that (never re-derives
scores or facts itself -- exactly what the wrapper printed is what gets
shown). If the server process dies mid-run, the next startup flips any
record stuck in `running` to `failed` ("server restarted mid-run") so
nothing looks perpetually in-flight.

A per-DB detail regen copies that DB's `fleet.conf` line into a throwaway
single-line, 0600 temp conf (appending `|detail` if not already flagged),
runs the same wrapper against just it, then deletes the incidental 1-row
fleet HTML byproduct (the run folder's `index.html`) and the temp conf --
only the canonical `detail_<alias>.html`, alongside it in the same
`reports/awr_fleet_<ts>_run<id>/` folder, is kept.

## Data & security

- `server/data/` (gitignored, created 0700) holds run records/logs, a
  `server.lock` single-instance guard, and scheduler state. Nothing here is
  a database credential -- connect strings are never stored, logged, or
  displayed by the server itself (only aliases; the wrapper's own
  `mask_conn` masking is defense-in-depth on top of that). `calendar/` holds the
  snapshot calendars.
- **No authentication.** Default bind is `127.0.0.1`. If you need remote
  access, put a reverse proxy with auth (or an SSH tunnel) in front --
  do not bind a non-loopback address without one. See the warning at the
  top of `server.conf.example`.
- **Cross-site requests are refused.** The state-changing routes
  (`POST /api/fleet/run`, `/api/detail/run`, `/api/single/run`, `/api/probe/run`, `/db/<alias>`) reject a request whose
  `Origin` / `Referer` names a different host than the one it was sent to
  (HTTP 403), so a web page open in your browser cannot start runs. This is
  not authentication: scripts that send neither header are accepted, and
  anyone who can reach the port can still use the server. Behind a reverse
  proxy that rewrites `Host`, have it pass `X-Forwarded-Host`.
- Report files are served only if the request shape fullmatches either a
  bare `[A-Za-z0-9._-]+\.html` filename or one `awr_fleet_<digits>_run
  <digits>/` folder segment followed by such a filename, **and** the
  resolved path still lives under `reports/` -- both checks run on every
  request, independent of each other.

## Retention

`[retention]` in `server.conf` prunes only artifacts the server itself
generated and recorded -- it never glob-deletes `reports/awr_*`, so ad-hoc
CLI-run reports are untouched. Retention runs at startup and after each
run; the newest fleet run and each database's newest successful detail
report are always kept. A single-database report is kept until its run record
falls out of `keep_run_records`. See the comments in `server.conf.example` for the
three knobs.

## Docker (easiest)

Everything for a container lives in `server/deploy/`. From the repo root,
with a real `fleet.conf` in place (copy `fleet.conf.example` and fill it in):

```bash
docker compose -f server/deploy/docker-compose.yml up -d --build
# open http://127.0.0.1:8765/
docker compose -f server/deploy/docker-compose.yml logs -f
docker compose -f server/deploy/docker-compose.yml down
```

The image (Oracle Linux 8 slim + Instant Client `sqlplus` + bash + python3)
runs the same `run_awr_fleet.sh` a human would. What you get for free:

- **Zero-config start.** No `server.conf`? The entrypoint seeds one from
  `server.conf.example` (on-demand-only defaults). Mount a hand-tuned
  `server.conf` later for schedule/retention/window params (see the
  commented volume in `docker-compose.yml`).
- **Reachable port, kept safe.** Inside the container the server binds
  `0.0.0.0` (127.0.0.1 there would be unreachable through the container
  boundary); the entrypoint forces this even if your `server.conf` says
  otherwise. The **security boundary is the host publish** -- compose maps
  the port to `127.0.0.1` only. It still has **no auth**: front it with an
  auth proxy or an SSH tunnel before exposing it beyond localhost.
- **Persistent data.** `reports/` and `server/data/` are bind-mounted, so
  generated reports and run history survive `down`/`up`.

Wallet / TNS-alias connect strings: mount your wallet and point `TNS_ADMIN`
at it (uncomment the two lines in `docker-compose.yml`). Bare
`user/pw@host:port/service` connect strings in `fleet.conf` need neither.

Full Docker docs — plain `docker run`, mounts, wallet/TNS, security, and
troubleshooting — are in [`server/deploy/README.md`](deploy/README.md).

## Other deployments

See `server/deploy/`:

- `awr-fleet-server.service` -- a systemd unit (Linux).
- `run-nohup.sh` -- a POSIX/AIX-friendly nohup wrapper for hosts without
  systemd.

## Tests

```bash
python3 -m unittest discover server/tests
```

Stdlib `unittest` only, no network required -- `tests/fake_bin/run_awr_fleet.sh`
and `run_awr_trend.sh` stand in for the real wrappers and `tests/fake_bin/sqlplus`
for the calendar's `sqlplus` (`AWRSERVE_WRAPPER`, `AWRSERVE_TREND_WRAPPER` and
`AWRSERVE_SQLPLUS` point a real server at another program), so the run lifecycle, summary parsing, and
route matrix are all exercised without touching a database.
