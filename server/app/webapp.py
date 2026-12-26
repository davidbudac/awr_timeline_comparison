"""ThreadingHTTPServer + a tiny hand-rolled route table.

`dispatch()` is a pure function of (ctx, method, path, headers, body) ->
Response -- deliberately decoupled from the socket layer so tests can drive
the whole route matrix (including path-traversal attempts) without opening
a single port. `make_handler_class()` is the thin glue that turns that into
a real http.server handler.
"""

import http.server
import json
import re
import time
import urllib.parse

from . import config as config_mod
from . import fleetconf, paths, records, rerun, runner


_RUN_ID_RE = re.compile(r"[A-Za-z0-9-]+")


class Response:
    def __init__(self, status, body=b"", content_type="text/plain; charset=utf-8", headers=None):
        self.status = status
        self.body = body if isinstance(body, bytes) else body.encode("utf-8")
        self.content_type = content_type
        self.headers = dict(headers) if headers else {}


def json_response(obj, status=200):
    return Response(status, body=json.dumps(obj, default=str).encode("utf-8"), content_type="application/json; charset=utf-8")


def html_response(html_str, status=200):
    return Response(status, body=html_str, content_type="text/html; charset=utf-8")


def text_response(text, status=200):
    return Response(status, body=text, content_type="text/plain; charset=utf-8")


def redirect(location, status=303):
    return Response(status, body=b"", headers={"Location": location})


def not_found(msg="not found"):
    return text_response(msg + "\n", status=404)


class AppContext:
    def __init__(self, config, run_manager, scheduler=None, data_dir=None, reports_dir=None):
        self.config = config
        self.run_manager = run_manager
        self.scheduler = scheduler
        self.data_dir = data_dir if data_dir is not None else paths.DATA_DIR
        self.reports_dir = reports_dir if reports_dir is not None else paths.REPORTS_DIR
        self.started_at = time.time()


def _content_type_base(content_type):
    return (content_type or "").split(";")[0].strip().lower()


def _parse_body(content_type, body_bytes):
    if not body_bytes:
        return {}
    ct = _content_type_base(content_type)
    if ct == "application/json":
        try:
            data = json.loads(body_bytes.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {}
        return data if isinstance(data, dict) else {}
    try:
        parsed = urllib.parse.parse_qs(body_bytes.decode("utf-8"), keep_blank_values=True)
    except UnicodeDecodeError:
        return {}
    return {k: v[0] for k, v in parsed.items()}


# ---------------------------------------------------------------------------
# Route handlers -- signature: (ctx, match, query, content_type, body) -> Response
# ---------------------------------------------------------------------------


def h_healthz(ctx, m, query, content_type, body):
    return text_response("ok\n")


def h_home(ctx, m, query, content_type, body):
    from . import views

    error = query.get("error", [None])[0]
    return html_response(views.render_home(ctx, error=error))


def _db_page_alias(ctx, m):
    """(alias, None), or (None, the error response). fleet.conf is the list."""
    from . import views

    alias = m.group("alias")
    try:
        entries = fleetconf.parse_fleet_conf(ctx.config.fleet.conf_path)
    except fleetconf.FleetConfError as exc:
        return None, html_response(views.render_error("Could not read fleet.conf: %s" % exc), status=500)
    if alias not in entries:
        return None, html_response(views.render_error("Unknown database: %s" % alias), status=404)
    return alias, None


def h_db(ctx, m, query, content_type, body):
    from . import views

    alias, refused = _db_page_alias(ctx, m)
    if refused:
        return refused
    preset = query.get("preset", [None])[0]
    if preset is not None and preset not in config_mod.SINGLE_PRESETS:
        return html_response(views.render_db(ctx, alias, message="Unknown preset: %s" % preset), status=400)
    return html_response(views.render_db(ctx, alias, preset=preset))


def h_db_run(ctx, m, query, content_type, body):
    """The forms of /db/<alias>. The body is the whole run form, or
    `preset` (a preset on top of the defaults), or `from` (the parameters of
    an earlier single run of this database). A refused request answers with
    the page, the entered values and the errors. Except for `from`, a report
    that already answers the request is opened instead of made again."""
    from . import views

    alias, refused = _db_page_alias(ctx, m)
    if refused:
        return refused
    data = _parse_body(content_type, body)
    if "preset" in data:
        if data["preset"] not in config_mod.SINGLE_PRESETS:
            return html_response(
                views.render_db(ctx, alias, message="Unknown preset: %s" % data["preset"]), status=400
            )
        given = dict(config_mod.SINGLE_PRESETS[data["preset"]][1])
    elif "from" in data:
        rec = None
        if _RUN_ID_RE.fullmatch(str(data["from"])):
            rec = records.load_record(ctx.data_dir, data["from"])
        if rec is None or rec.get("kind") != records.KIND_SINGLE or rec.get("alias") != alias:
            return html_response(views.render_db(ctx, alias, message="That run no longer exists."), status=404)
        given = dict(rec.get("params") or {})
    else:
        given = data
    try:
        rec, reused = ctx.run_manager.request_single(alias, given, force="from" in data)
    except config_mod.ParamError as exc:
        fields = [k for k in exc.errors if k is not None]
        message = "Not started. "
        if fields:
            message += "%d value%s to correct below." % (len(fields), "" if len(fields) == 1 else "s")
        if None in exc.errors:
            message += " " + exc.errors[None]
        return html_response(
            views.render_db(ctx, alias, params=given, errors=exc.errors, message=message), status=400
        )
    except runner.NotFoundError as exc:
        return html_response(views.render_error(str(exc)), status=404)
    except runner.ConflictError as exc:
        return html_response(
            views.render_db(ctx, alias, params=given, message="Not started: %s." % exc), status=409
        )
    return redirect(_view_url(rec, reused))


def _view_url(rec, reused=False):
    return "/view/%s%s" % (urllib.parse.quote(rec["run_id"]), "?reused=1" if reused else "")


def _view_record(ctx, m):
    """(record, None), or (None, the error response)."""
    from . import views

    rec = records.load_record(ctx.data_dir, m.group("run_id"))
    if rec is None:
        return None, html_response(views.render_error("No such run: %s" % m.group("run_id")), status=404)
    return rec, None


def h_view(ctx, m, query, content_type, body):
    from . import views

    rec, refused = _view_record(ctx, m)
    if refused:
        return refused
    if rec.get("kind") != records.KIND_SINGLE:
        return redirect("/runs/%s" % urllib.parse.quote(rec["run_id"]))
    return html_response(views.render_view(ctx, rec, reused="reused" in query))


def h_view_action(ctx, m, query, content_type, body):
    """The toolbar: `action` is one of rerun.CHANGES. Queues the run with that
    one change and goes to it, or to the report that already shows it."""
    from . import views

    rec, refused = _view_record(ctx, m)
    if refused:
        return refused

    def refuse(status, msg):
        return html_response(views.render_view(ctx, rec, message=msg), status=status)

    if rec.get("kind") != records.KIND_SINGLE:
        return html_response(views.render_error("Not a single-database run."), status=400)
    action = str(_parse_body(content_type, body).get("action") or "")
    alias = rec["alias"]
    try:
        params = rerun.changed_params(rec, action, ctx.run_manager.db_now(alias))
        new, reused = ctx.run_manager.request_single(alias, params, force=action == "again")
    except (rerun.ChangeError, config_mod.ParamError) as exc:
        return refuse(400, "Not started: %s." % exc)
    except runner.NotFoundError as exc:
        return refuse(404, "Not started: %s." % exc)
    except runner.ConflictError as exc:
        # A second click: the run it asks for is on its way.
        return redirect(_view_url({"run_id": exc.run_id}))
    return redirect(_view_url(new, reused))


def h_view_keep(ctx, m, query, content_type, body):
    """keep=1 or 0; back=db returns to the report list of the database."""
    from . import views

    is_json = _content_type_base(content_type) == "application/json"
    data = _parse_body(content_type, body)
    keep = {"1": True, "true": True, "0": False, "false": False}.get(str(data.get("keep")).lower())
    if keep is None:
        status, msg = 400, "'keep' must be 1 or 0"
    else:
        rec = ctx.run_manager.set_keep(m.group("run_id"), keep)
        if rec is not None:
            if is_json:
                return json_response({"run_id": rec["run_id"], "keep": rec["keep"]})
            if data.get("back") == "db":
                return redirect("/db/%s#reports" % urllib.parse.quote(rec["alias"], safe=""))
            return redirect(_view_url(rec))
        status, msg = 404, "No such report."
    if is_json:
        return json_response({"error": msg}, status=status)
    return html_response(views.render_error(msg), status=status)


def h_db_calendar(ctx, m, query, content_type, body):
    """The calendar alone: the page fetches it again after a refresh, so the
    values typed into the form stay."""
    from . import views

    alias, refused = _db_page_alias(ctx, m)
    if refused:
        return refused
    return html_response(views.render_calendar(ctx, alias))


def h_runs(ctx, m, query, content_type, body):
    from . import views

    return html_response(views.render_runs(ctx))


def h_run_detail(ctx, m, query, content_type, body):
    from . import views

    run_id = m.group("run_id")
    rec = records.load_record(ctx.data_dir, run_id)
    if rec is None:
        return not_found("no such run: %s" % run_id)
    return html_response(views.render_run_detail(ctx, rec))


def h_report_file(ctx, m, query, content_type, body):
    filename = m.group("filename")
    p = paths.safe_report_path(filename, reports_dir=ctx.reports_dir)
    if p is None or not p.is_file():
        return not_found("no such report")
    try:
        data = p.read_bytes()
    except OSError:
        return not_found("no such report")
    return Response(200, body=data, content_type="text/html; charset=utf-8")


def h_api_fleet_run(ctx, m, query, content_type, body):
    is_json = _content_type_base(content_type) == "application/json"
    try:
        rec = ctx.run_manager.enqueue_fleet("manual")
    except runner.ConflictError as exc:
        if is_json:
            return json_response({"error": str(exc)}, status=409)
        return redirect("/?error=" + urllib.parse.quote(str(exc)))
    if is_json:
        return json_response({"run_id": rec["run_id"], "state": rec["state"]}, status=202)
    return redirect("/runs/%s" % urllib.parse.quote(rec["run_id"]))


def h_api_detail_run(ctx, m, query, content_type, body):
    is_json = _content_type_base(content_type) == "application/json"
    data = _parse_body(content_type, body)
    alias = str(data.get("alias") or "").strip()
    if not alias or not fleetconf.ALIAS_RE.match(alias):
        msg = "missing or invalid 'alias'"
        if is_json:
            return json_response({"error": msg}, status=400)
        return redirect("/?error=" + urllib.parse.quote(msg))
    try:
        rec = ctx.run_manager.enqueue_detail(alias, "manual")
    except runner.NotFoundError as exc:
        if is_json:
            return json_response({"error": str(exc)}, status=404)
        return redirect("/?error=" + urllib.parse.quote(str(exc)))
    except runner.ConflictError as exc:
        if is_json:
            return json_response({"error": str(exc)}, status=409)
        return redirect("/?error=" + urllib.parse.quote(str(exc)))
    if is_json:
        return json_response({"run_id": rec["run_id"], "state": rec["state"]}, status=202)
    return redirect("/runs/%s" % urllib.parse.quote(rec["run_id"]))


def h_api_single_run(ctx, m, query, content_type, body):
    """Body: alias, plus any of config.SINGLE_DEFAULTS. A name that is left
    out (and a blank one, where blank has no meaning) takes the [single]
    default; an unknown name is an error, not a silent default. When a
    finished report already answers the request, the answer names it (200,
    "reused": true) and nothing runs; `force` makes a new one."""
    is_json = _content_type_base(content_type) == "application/json"

    def refuse(status, msg):
        if is_json:
            return json_response({"error": msg}, status=status)
        return redirect("/?error=" + urllib.parse.quote(msg))

    data = _parse_body(content_type, body)
    alias = str(data.pop("alias", None) or "").strip()
    if not alias or not fleetconf.ALIAS_RE.match(alias):
        return refuse(400, "missing or invalid 'alias'")
    force = {"": False, "0": False, "false": False, "1": True, "true": True}.get(
        str(data.pop("force", "")).strip().lower()
    )
    if force is None:
        return refuse(400, "force must be 1 or 0")
    try:
        rec, reused = ctx.run_manager.request_single(alias, data, force=force)
    except config_mod.ParamError as exc:
        return refuse(400, str(exc))
    except runner.NotFoundError as exc:
        return refuse(404, str(exc))
    except runner.ConflictError as exc:
        return refuse(409, str(exc))
    if is_json:
        out = {"run_id": rec["run_id"], "state": rec["state"]}
        if reused:
            return json_response(dict(out, reused=True))
        return json_response(out, status=202)
    return redirect(_view_url(rec, reused))


def h_api_probe_run(ctx, m, query, content_type, body):
    """Read the snapshot calendar of `alias` again."""
    is_json = _content_type_base(content_type) == "application/json"
    alias = str(_parse_body(content_type, body).get("alias") or "").strip()

    def refuse(status, msg):
        if is_json:
            return json_response({"error": msg}, status=status)
        return redirect("/?error=" + urllib.parse.quote(msg))

    if not alias or not fleetconf.ALIAS_RE.match(alias):
        return refuse(400, "missing or invalid 'alias'")
    page = "/db/%s#calendar" % urllib.parse.quote(alias, safe="")
    try:
        rec = ctx.run_manager.enqueue_probe(alias, "manual")
    except runner.NotFoundError as exc:
        return refuse(404, str(exc))
    except runner.ConflictError as exc:
        # The page says that it is being read: nothing to explain there.
        return json_response({"error": str(exc)}, status=409) if is_json else redirect(page)
    if is_json:
        return json_response({"run_id": rec["run_id"], "state": rec["state"]}, status=202)
    return redirect(page)


def h_api_status(ctx, m, query, content_type, body):
    st = ctx.run_manager.status()
    sched = ctx.scheduler.status() if ctx.scheduler else {"enabled": False}
    return json_response({"run_manager": st, "scheduler": sched, "server_time": time.time()})


def h_api_runs(ctx, m, query, content_type, body):
    return json_response({"runs": records.list_records(ctx.data_dir)})


def h_api_run(ctx, m, query, content_type, body):
    run_id = m.group("run_id")
    rec = records.load_record(ctx.data_dir, run_id)
    if rec is None:
        return json_response({"error": "no such run"}, status=404)
    return json_response(rec)


def h_api_run_log(ctx, m, query, content_type, body):
    run_id = m.group("run_id")
    rec = records.load_record(ctx.data_dir, run_id)
    if rec is None:
        return json_response({"error": "no such run"}, status=404)
    offset = 0
    if "offset" in query:
        try:
            offset = max(0, int(query["offset"][0]))
        except (ValueError, IndexError):
            offset = 0
    lp = records.log_path(ctx.data_dir, run_id)
    chunk = b""
    total = 0
    if lp.exists():
        try:
            data = lp.read_bytes()
        except OSError:
            data = b""
        total = len(data)
        chunk = data[offset:]
    eof = rec.get("state") not in (records.STATE_QUEUED, records.STATE_RUNNING)
    resp = Response(200, body=chunk, content_type="text/plain; charset=utf-8")
    resp.headers["X-Log-Offset"] = str(total)
    resp.headers["X-Log-EOF"] = "1" if eof else "0"
    return resp


ROUTES = [
    ("GET", re.compile(r"^/healthz$"), h_healthz),
    ("GET", re.compile(r"^/$"), h_home),
    ("GET", re.compile(r"^/db/(?P<alias>[^/]+)$"), h_db),
    ("POST", re.compile(r"^/db/(?P<alias>[^/]+)$"), h_db_run),
    ("GET", re.compile(r"^/db/(?P<alias>[^/]+)/calendar$"), h_db_calendar),
    ("GET", re.compile(r"^/runs$"), h_runs),
    ("GET", re.compile(r"^/runs/(?P<run_id>[^/]+)$"), h_run_detail),
    ("GET", re.compile(r"^/view/(?P<run_id>[A-Za-z0-9-]+)$"), h_view),
    ("POST", re.compile(r"^/view/(?P<run_id>[A-Za-z0-9-]+)$"), h_view_action),
    ("POST", re.compile(r"^/view/(?P<run_id>[A-Za-z0-9-]+)/keep$"), h_view_keep),
    # One optional run-folder segment ahead of the filename (the current
    # per-run folder layout, e.g. "awr_fleet_<ts>_run<id>/index.html") --
    # safe_report_path() does the real shape/containment validation; this
    # regex just caps it at "at most one slash" so a deeper traversal
    # attempt never even reaches that check.
    ("GET", re.compile(r"^/reports/(?P<filename>[^/]+(?:/[^/]+)?)$"), h_report_file),
    ("POST", re.compile(r"^/api/fleet/run$"), h_api_fleet_run),
    ("POST", re.compile(r"^/api/detail/run$"), h_api_detail_run),
    ("POST", re.compile(r"^/api/single/run$"), h_api_single_run),
    ("POST", re.compile(r"^/api/probe/run$"), h_api_probe_run),
    ("GET", re.compile(r"^/api/status$"), h_api_status),
    ("GET", re.compile(r"^/api/runs$"), h_api_runs),
    ("GET", re.compile(r"^/api/runs/(?P<run_id>[^/]+)/log$"), h_api_run_log),
    ("GET", re.compile(r"^/api/runs/(?P<run_id>[^/]+)$"), h_api_run),
]


def _same_origin(headers):
    """Request-authenticity check for state-changing (POST) routes.

    A browser attaches Origin (or at least Referer) to a cross-site POST and
    a page on another site cannot forge either, so a POST is accepted when:
      - it carries neither header (curl / scripts -- not driven by a web
        page), or
      - the header's host[:port] equals the Host the request was sent to
        (or X-Forwarded-Host, when a reverse proxy rewrote Host).
    'Origin: null' (an opaque origin) is refused. This is not
    authentication -- see server/README.md, "Data & security".
    """
    if not headers:
        return True
    source = headers.get("Origin")
    if source is None:
        source = headers.get("Referer")
    if source is None:
        return True
    source = source.strip()
    if not source or source.lower() == "null":
        return False
    try:
        netloc = urllib.parse.urlsplit(source).netloc.lower()
    except ValueError:
        return False
    if not netloc:
        return False
    allowed = set()
    for name in ("Host", "X-Forwarded-Host"):
        value = headers.get(name)
        if value:
            for part in value.split(","):
                part = part.strip().lower()
                if part:
                    allowed.add(part)
    return netloc in allowed


def dispatch(ctx, method, raw_path, headers, body):
    """headers: a mapping supporting .get(name) case-insensitively (an
    http.client.HTTPMessage works; a plain dict with a 'Content-Type' key
    works fine too for tests)."""
    parsed = urllib.parse.urlsplit(raw_path)
    path = urllib.parse.unquote(parsed.path)
    query = urllib.parse.parse_qs(parsed.query)
    content_type = headers.get("Content-Type") if headers else None

    matched_path = False
    for rt_method, regex, handler in ROUTES:
        m = regex.fullmatch(path)
        if not m:
            continue
        matched_path = True
        if rt_method == method:
            if method == "POST" and not _same_origin(headers):
                return text_response("cross-origin request refused\n", status=403)
            try:
                return handler(ctx, m, query, content_type, body)
            except Exception as exc:  # pragma: no cover -- last-resort safety net
                return json_response({"error": "internal server error: %s" % exc}, status=500)
    if matched_path:
        return text_response("method not allowed\n", status=405)
    return not_found("no such route: %s %s" % (method, path))


def make_handler_class(ctx):
    class Handler(http.server.BaseHTTPRequestHandler):
        server_version = "AWRFleetServer/0.1"

        def log_message(self, fmt, *args):  # noqa: A002 - stdlib signature
            pass

        def _handle(self, method):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length > 0 else b""
            resp = dispatch(ctx, method, self.path, self.headers, body)
            self.send_response(resp.status)
            self.send_header("Content-Type", resp.content_type)
            self.send_header("Content-Length", str(len(resp.body)))
            for k, v in resp.headers.items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(resp.body)

        def do_GET(self):
            self._handle("GET")

        def do_POST(self):
            self._handle("POST")

    return Handler


def create_server(ctx):
    handler_cls = make_handler_class(ctx)
    return http.server.ThreadingHTTPServer((ctx.config.bind_host, ctx.config.port), handler_cls)
