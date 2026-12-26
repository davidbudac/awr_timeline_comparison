"""Job queue + worker thread: the one place that shells out to
run_awr_fleet.sh (fleet and detail jobs), run_awr_trend.sh (single jobs) and
sqlplus with server/sql/probe.sql (probe jobs: the snapshot calendar).

Serialization model: a single
queue.Queue consumed by exactly one worker thread, so at most one wrapper
subprocess ever runs at a time. A manual duplicate enqueue (fleet, or a
detail regen for an alias already queued/running, or a single run with the
same alias and parameters) is refused with a Conflict; a *scheduled* duplicate is recorded as a visible 'skipped' run
instead of raising, so schedule-triggered callers never need to handle an
exception.

A report never waits for a probe: every other job is taken before a queued
probe, and one that arrives while a probe runs stops it. The stopped probe
goes back to the queue.
"""

import os
import queue
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from . import config as config_mod
from . import fleetconf, paths, records, rerun, retention, snapcal

WRAPPER_ENV_VAR = "AWRSERVE_WRAPPER"
DEFAULT_WRAPPER = "run_awr_fleet.sh"
TREND_WRAPPER_ENV_VAR = "AWRSERVE_TREND_WRAPPER"
DEFAULT_TREND_WRAPPER = "run_awr_trend.sh"
SQLPLUS_ENV_VAR = "AWRSERVE_SQLPLUS"
DEFAULT_SQLPLUS = "sqlplus"


class ConflictError(Exception):
    """A manual run was requested while an equivalent job is already
    queued or running. `run_id` is that job, where the caller can use it."""

    def __init__(self, message, run_id=None):
        super().__init__(message)
        self.run_id = run_id


class NotFoundError(Exception):
    """Requested alias/run does not exist."""


def _tail_error(exit_code, log_text, n=20, what="Report:"):
    lines = [l for l in log_text.splitlines() if l.strip()]
    tail = lines[-n:]
    prefix = "wrapper exited %s without a usable '%s' line" % (
        exit_code if exit_code is not None else "?",
        what,
    )
    if tail:
        return prefix + "\n" + "\n".join(tail)
    return prefix


class RunManager:
    def __init__(
        self,
        config,
        data_dir=None,
        cwd=None,
        wrapper_path=None,
        popen=subprocess.Popen,
        trend_wrapper_path=None,
        sqlplus_path=None,
    ):
        self.config = config
        self.data_dir = Path(data_dir) if data_dir else paths.DATA_DIR
        self.cwd = str(Path(cwd)) if cwd else str(paths.REPO_ROOT)
        self.reports_dir = Path(self.cwd) / "reports"
        self.wrapper_path = wrapper_path or os.environ.get(WRAPPER_ENV_VAR, DEFAULT_WRAPPER)
        self.trend_wrapper_path = trend_wrapper_path or os.environ.get(
            TREND_WRAPPER_ENV_VAR, DEFAULT_TREND_WRAPPER
        )
        self.sqlplus_path = sqlplus_path or os.environ.get(SQLPLUS_ENV_VAR, DEFAULT_SQLPLUS)
        self._popen = popen
        self._queue = queue.Queue()
        self._lock = threading.RLock()
        # Held by whoever rewrites a finished record: retention and set_keep.
        self._finished_lock = threading.Lock()
        self._current_job = None
        self._queued_jobs = []
        self._worker_thread = None
        self._stop = threading.Event()
        self._current_proc = None

    # ------------------------------------------------------------------
    # lifecycle
    # ------------------------------------------------------------------
    def start(self):
        paths.ensure_data_dirs(self.data_dir)
        self._purge_stale_detail_confs()
        self.reports_dir.mkdir(parents=True, exist_ok=True)
        recovered = records.recover_unfinished(self.data_dir)
        self._prune()
        self._worker_thread = threading.Thread(
            target=self._worker_loop, name="awrserve-worker", daemon=True
        )
        self._worker_thread.start()
        return recovered

    def _purge_stale_detail_confs(self):
        """A detail run's temp conf holds a verbatim fleet.conf line (possibly
        a password). The worker deletes it when the run ends; this removes
        any left behind by a server that was killed mid-run. Safe at
        startup: the single-instance lock guarantees no other worker is
        using the directory."""
        tmp_dir = self.data_dir / "tmp"
        try:
            leftovers = list(tmp_dir.glob("detail_*.conf"))
        except OSError:
            return 0
        removed = 0
        for p in leftovers:
            try:
                p.unlink()
                removed += 1
            except OSError:
                pass
        return removed

    def _prune(self):
        """Apply [retention] (see retention.prune_runs). Called at startup
        and after every job, always from a point where no wrapper is
        running. Never raises: housekeeping must not fail a run. The newest
        fleet run, the newest single report per alias and the newest record
        are always kept, whatever the configured numbers."""
        ret = getattr(self.config, "retention", None)
        if ret is None:
            return None
        try:
            with self._finished_lock:
                return retention.prune_runs(
                    self.data_dir,
                    reports_dir=self.reports_dir,
                    keep_fleet_runs=max(1, ret.keep_fleet_runs),
                    keep_days=ret.keep_days,
                    keep_run_records=max(1, ret.keep_run_records),
                    keep_single_per_alias=max(1, ret.keep_single_per_alias),
                )
        except Exception:
            return None

    def stop(self, timeout=5):
        """Shut down: terminate a wrapper that is still running (its whole
        process group -- the wrapper, its per-DB jobs and their sqlplus
        children), then stop the worker. Without this the wrapper would
        outlive the server and a restarted server could start a second run
        next to it."""
        self._stop.set()
        proc = self._current_proc
        if proc is not None and proc.poll() is None:
            self._killpg(proc.pid, "SIGTERM")
            try:
                proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                self._killpg(proc.pid, "SIGKILL")
        self._queue.put(None)
        if self._worker_thread:
            self._worker_thread.join(timeout=timeout)

    # ------------------------------------------------------------------
    # enqueue
    # ------------------------------------------------------------------
    def _fleet_params_dict(self):
        p = self.config.fleet
        return {
            "target_end": p.target_end,
            "win_hours": p.win_hours,
            "weeks_back": p.weeks_back,
            "top_n": p.top_n,
            "step": p.step,
            "step_unit": p.step_unit,
        }

    def _has_pending_fleet_locked(self):
        if self._current_job and self._current_job["kind"] == records.KIND_FLEET:
            return True
        return any(j["kind"] == records.KIND_FLEET for j in self._queued_jobs)

    def _has_pending_detail_locked(self, alias):
        if (
            self._current_job
            and self._current_job["kind"] == records.KIND_DETAIL
            and self._current_job.get("alias") == alias
        ):
            return True
        return any(
            j["kind"] == records.KIND_DETAIL and j.get("alias") == alias
            for j in self._queued_jobs
        )

    def enqueue_fleet(self, trigger):
        with self._lock:
            if self._has_pending_fleet_locked():
                if trigger == "manual":
                    raise ConflictError("a fleet run is already queued or running")
                rec = records.new_record(
                    records.new_run_id(), records.KIND_FLEET, trigger, params=self._fleet_params_dict()
                )
                rec["state"] = records.STATE_SKIPPED
                rec["error"] = "skipped: a fleet run was already queued or running"
                rec["ended_at"] = rec["queued_at"]
                records.save_record(self.data_dir, rec)
                return rec

            run_id = records.new_run_id()
            rec = records.new_record(
                run_id, records.KIND_FLEET, trigger, params=self._fleet_params_dict()
            )
            records.save_record(self.data_dir, rec)
            job = {"kind": records.KIND_FLEET, "trigger": trigger, "run_id": run_id, "alias": None}
            self._submit_locked(job)
            return rec

    def enqueue_detail(self, alias, trigger):
        try:
            entries = fleetconf.parse_fleet_conf(self.config.fleet.conf_path)
        except fleetconf.FleetConfError as exc:
            raise NotFoundError("cannot read fleet.conf: %s" % exc)
        if alias not in entries:
            raise NotFoundError("unknown alias: %s" % alias)

        with self._lock:
            if self._has_pending_detail_locked(alias):
                if trigger == "manual":
                    raise ConflictError(
                        "a detail run for '%s' is already queued or running" % alias
                    )
                rec = records.new_record(
                    records.new_run_id(),
                    records.KIND_DETAIL,
                    trigger,
                    alias=alias,
                    params=self._fleet_params_dict(),
                )
                rec["state"] = records.STATE_SKIPPED
                rec["error"] = "skipped: a detail run for '%s' was already queued or running" % alias
                rec["ended_at"] = rec["queued_at"]
                records.save_record(self.data_dir, rec)
                return rec

            run_id = records.new_run_id()
            rec = records.new_record(
                run_id, records.KIND_DETAIL, trigger, alias=alias, params=self._fleet_params_dict()
            )
            records.save_record(self.data_dir, rec)
            job = {
                "kind": records.KIND_DETAIL,
                "trigger": trigger,
                "run_id": run_id,
                "alias": alias,
            }
            self._submit_locked(job)
            return rec

    def _has_pending_single_locked(self, alias, params):
        """The run_id of that job, or None."""
        jobs = list(self._queued_jobs)
        if self._current_job:
            jobs.append(self._current_job)
        return next(
            (
                j["run_id"]
                for j in jobs
                if j["kind"] == records.KIND_SINGLE and j.get("alias") == alias and j.get("params") == params
            ),
            None,
        )

    def db_now(self, alias, recs=None):
        """The latest time the clock of the database can show now."""
        if recs is None:
            recs = records.list_records(self.data_dir)
        return rerun.db_clock(recs, alias, snapcal.load(self.data_dir, alias), time.time())[1]

    def request_single(self, alias, params, force=False):
        """A manual request: (record, reused). `reused` is True when a
        finished report already answers it and `force` is not set; nothing is
        queued then. Raises what enqueue_single raises."""
        self._require_alias(alias)
        params = config_mod.norm_single_params(params, defaults=self.config.single.params, root=self.cwd)
        if not force:
            rec = rerun.find_report(
                records.list_records(self.data_dir),
                alias,
                params,
                self.reports_dir,
                self.cwd,
                snapcal.load(self.data_dir, alias),
                time.time(),
            )
            if rec is not None:
                return rec, True
        return self.enqueue_single(alias, params, "manual"), False

    def set_keep(self, run_id, keep):
        """Set or clear the "keep" flag of a finished single report. Returns
        the record, or None when there is no such report to keep."""
        with self._finished_lock:
            rec = records.load_record(self.data_dir, run_id)
            if rec is None or rec.get("kind") != records.KIND_SINGLE or rec.get("state") != records.STATE_SUCCESS:
                return None
            # The flag can always be cleared, or a record whose file was
            # deleted by hand would stay for good.
            if keep and not rerun.finished_reports([rec], self.reports_dir):
                return None
            rec["keep"] = bool(keep)
            records.save_record(self.data_dir, rec)
            return rec

    def _require_alias(self, alias):
        try:
            entries = fleetconf.parse_fleet_conf(self.config.fleet.conf_path)
        except fleetconf.FleetConfError as exc:
            raise NotFoundError("cannot read fleet.conf: %s" % exc)
        if alias not in entries:
            raise NotFoundError("unknown alias: %s" % alias)

    def enqueue_single(self, alias, params, trigger):
        """Queue one run of run_awr_trend.sh for `alias`. `params` holds any
        subset of config.SINGLE_DEFAULTS; the rest comes from [single].
        Raises config.ParamError on a bad value, before anything is queued."""
        self._require_alias(alias)
        params = config_mod.norm_single_params(params, defaults=self.config.single.params, root=self.cwd)

        with self._lock:
            pending = self._has_pending_single_locked(alias, params)
            if pending and trigger == "manual":
                raise ConflictError(
                    "a run for '%s' with the same parameters is already queued or running" % alias,
                    run_id=pending,
                )
            run_id = records.new_run_id()
            rec = records.new_record(run_id, records.KIND_SINGLE, trigger, alias=alias, params=params)
            if pending:
                rec["state"] = records.STATE_SKIPPED
                rec["error"] = "skipped: the same run for '%s' was already queued or running" % alias
                rec["ended_at"] = rec["queued_at"]
                records.save_record(self.data_dir, rec)
                return rec
            records.save_record(self.data_dir, rec)
            job = {
                "kind": records.KIND_SINGLE,
                "trigger": trigger,
                "run_id": run_id,
                "alias": alias,
                "params": params,
            }
            self._submit_locked(job)
            return rec

    def _has_pending_probe_locked(self, alias):
        jobs = list(self._queued_jobs)
        if self._current_job:
            jobs.append(self._current_job)
        return any(j["kind"] == records.KIND_PROBE and j.get("alias") == alias for j in jobs)

    def probe_pending(self, alias):
        """A probe of `alias` is queued or running in this process."""
        with self._lock:
            return self._has_pending_probe_locked(alias)

    def enqueue_probe(self, alias, trigger):
        """Queue one read of the snapshot calendar of `alias`. It uses the
        [single] defaults, so it picks the AWR history a default run picks."""
        try:
            entries = fleetconf.parse_fleet_conf(self.config.fleet.conf_path)
        except fleetconf.FleetConfError as exc:
            raise NotFoundError("cannot read fleet.conf: %s" % exc)
        if alias not in entries:
            raise NotFoundError("unknown alias: %s" % alias)
        params = snapcal.resolver_params(self.config.single.params)

        with self._lock:
            if self._has_pending_probe_locked(alias):
                raise ConflictError("the calendar of '%s' is already being read" % alias)
            run_id = records.new_run_id()
            rec = records.new_record(run_id, records.KIND_PROBE, trigger, alias=alias, params=params)
            records.save_record(self.data_dir, rec)
            self._submit_locked(
                {
                    "kind": records.KIND_PROBE,
                    "trigger": trigger,
                    "run_id": run_id,
                    "alias": alias,
                    "params": params,
                }
            )
            return rec

    def _submit_locked(self, job):
        self._queued_jobs.append(job)
        self._queue.put(job)
        current = self._current_job
        if job["kind"] != records.KIND_PROBE and current and current["kind"] == records.KIND_PROBE:
            # Flag first, then the process: _run_subprocess does it the other
            # way round, so one of the two always sees the other.
            current["yield"] = True
            proc = self._current_proc
            if proc is not None and proc.poll() is None:
                self._killpg(proc.pid, "SIGTERM")

    # ------------------------------------------------------------------
    # status
    # ------------------------------------------------------------------
    def status(self):
        with self._lock:
            current = None
            if self._current_job:
                current = dict(self._current_job)
                rec = records.load_record(self.data_dir, current["run_id"])
                if rec:
                    current["state"] = rec.get("state")
                    if rec.get("kind") == records.KIND_FLEET and rec.get("state") == records.STATE_RUNNING:
                        current["progress"] = self._progress_probe(
                            current.get("started_wall") or rec.get("started_at") or time.time()
                        )
            queued = [dict(j) for j in self._queued_jobs]
        return {"current": current, "queued": queued, "queue_length": len(queued)}

    def _progress_probe(self, started_at):
        """Read-only best-effort 'N/M done' probe from the newest
        reports/fleet_work_* dir with mtime >= job start. Never raises,
        never affects the final record -- ambiguity (0 or >1 candidate
        workdirs) just sets a flag, never fails the run."""
        try:
            if not self.reports_dir.is_dir():
                return None
            candidates = []
            for p in self.reports_dir.glob("fleet_work_*"):
                try:
                    if p.is_dir() and p.stat().st_mtime >= started_at - 5:
                        candidates.append(p)
                except OSError:
                    continue
            if not candidates:
                return {"ambiguous": False, "done": None, "total": None, "workdir": None}
            candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
            ambiguous = len(candidates) > 1
            chosen = candidates[0]
            manifest = chosen / "manifest.tsv"
            total = None
            done = 0
            if manifest.is_file():
                lines = [
                    l
                    for l in manifest.read_text(encoding="utf-8", errors="replace").splitlines()
                    if l.strip()
                ]
                total = len(lines)
                for line in lines:
                    alias = line.split("\t")[0] if line else None
                    if alias and (chosen / ("%s.rc" % alias)).exists():
                        done += 1
            return {"ambiguous": ambiguous, "done": done, "total": total, "workdir": str(chosen)}
        except OSError:
            return None

    # ------------------------------------------------------------------
    # worker
    # ------------------------------------------------------------------
    def _worker_loop(self):
        while True:
            job = self._queue.get()
            if job is None:
                self._queue.task_done()
                if self._stop.is_set():
                    return
                continue
            if self._stop.is_set():
                # shutting down: do not start another wrapper
                self._queue.task_done()
                continue
            with self._lock:
                # One queue entry per queued job, but not in order: a probe
                # is only taken when nothing else waits.
                if self._queued_jobs:
                    job = next(
                        (j for j in self._queued_jobs if j["kind"] != records.KIND_PROBE), self._queued_jobs[0]
                    )
                    self._queued_jobs.remove(job)
                job["started_wall"] = time.time()
                self._current_job = job
            try:
                self._run_job(job)
            finally:
                self._prune()
                with self._lock:
                    self._current_job = None
                self._queue.task_done()

    def _fleet_argv(self, conf_path):
        p = self.config.fleet
        return ["bash", self.wrapper_path, conf_path] + p.argv_tail()

    def _build_env(self, extra=None):
        env = dict(os.environ)
        env.update(self.config.env)
        if extra:
            env.update(extra)
        return env

    def _make_detail_conf(self, alias):
        entries = fleetconf.parse_fleet_conf(self.config.fleet.conf_path)
        entry = entries[alias]
        line = fleetconf.detail_conf_line(entry)
        tmp_dir = self.data_dir / "tmp"
        tmp_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd, tmp_path = tempfile.mkstemp(dir=str(tmp_dir), prefix="detail_%s_" % alias, suffix=".conf")
        try:
            os.close(fd)
            os.chmod(tmp_path, 0o600)
            with open(tmp_path, "w", encoding="utf-8") as f:
                f.write(line + "\n")
        except Exception:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
            raise
        return tmp_path

    def _run_subprocess(self, argv, env, log_path, max_run_minutes, stdin_text=None):
        """Run argv, capturing combined stdout+stderr to log_path. Enforces
        max_run_minutes: SIGTERM the process group, wait 30s, SIGKILL.
        `stdin_text` must be small: it is written in one go."""
        timed_out = False
        with open(log_path, "wb") as logf:
            proc = self._popen(
                argv,
                cwd=self.cwd,
                env=env,
                stdout=logf,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL if stdin_text is None else subprocess.PIPE,
                start_new_session=True,
            )
            self._current_proc = proc
            if (self._current_job or {}).get("yield"):
                self._killpg(proc.pid, "SIGTERM")
            if stdin_text is not None:
                try:
                    with proc.stdin as f:
                        f.write(stdin_text.encode("utf-8"))
                except OSError:
                    pass  # it ended before reading: the exit code tells
            timeout_s = max_run_minutes * 60 if max_run_minutes else None
            try:
                try:
                    exit_code = proc.wait(timeout=timeout_s)
                except subprocess.TimeoutExpired:
                    timed_out = True
                    self._killpg(proc.pid, "SIGTERM")
                    try:
                        exit_code = proc.wait(timeout=30)
                    except subprocess.TimeoutExpired:
                        self._killpg(proc.pid, "SIGKILL")
                        exit_code = proc.wait()
            finally:
                self._current_proc = None
        return exit_code, timed_out

    @staticmethod
    def _killpg(pid, signame):
        import signal

        sig = getattr(signal, signame)
        try:
            os.killpg(pid, sig)
        except (ProcessLookupError, PermissionError, OSError):
            pass

    def _finalize_fleet(self, rec, exit_code, summary, timed_out, log_text):
        rec["exit_code"] = exit_code
        rec["databases"] = summary["databases"]
        rec["report_path"] = summary["report_path"]
        rec["wrapper_run_id"] = summary["wrapper_run_id"]
        # The wrapper deletes the workdir on a clean success and only keeps it
        # when something needs inspecting. The summary can't tell us which
        # happened, so only record a workdir that actually exists on disk --
        # otherwise the run page would advertise a directory that's gone.
        rec["workdir"] = None
        if summary["wrapper_run_id"]:
            wd_name = records.fleet_workdir_name(summary["wrapper_run_id"])
            if (self.reports_dir / wd_name).is_dir():
                rec["workdir"] = wd_name
        if timed_out:
            rec["warnings"].append(
                "run exceeded max_run_minutes=%d and was terminated"
                % self.config.fleet.max_run_minutes
            )
        if summary["report_path"] and exit_code == 0:
            any_error = any(d.get("status") == "ERROR" for d in summary["databases"])
            rec["state"] = records.STATE_PARTIAL if any_error else records.STATE_SUCCESS
        else:
            rec["state"] = records.STATE_FAILED
            rec["error"] = _tail_error(exit_code, log_text)

    def _finalize_detail(self, rec, exit_code, summary, timed_out, alias, log_text):
        rec["exit_code"] = exit_code
        rec["databases"] = summary["databases"]
        entry = None
        for d in summary["databases"]:
            if d.get("alias") == alias:
                entry = d
                break
        detail_path_str = None
        if summary["wrapper_run_id"]:
            fname = records.detail_report_filename(
                alias, summary["wrapper_run_id"], report_path=summary.get("report_path")
            )
            full = self.reports_dir / fname
            if full.is_file():
                detail_path_str = "reports/%s" % fname
        rec["report_path"] = detail_path_str
        if timed_out:
            rec["warnings"].append(
                "run exceeded max_run_minutes=%d and was terminated"
                % self.config.fleet.max_run_minutes
            )
        ok = (
            exit_code == 0
            and entry is not None
            and entry.get("status") == "OK"
            and entry.get("detail") == "ok"
            and detail_path_str is not None
        )
        rec["state"] = records.STATE_SUCCESS if ok else records.STATE_FAILED
        if not ok:
            rec["error"] = _tail_error(exit_code, log_text)

    def _single_argv(self, conn, params):
        """run_awr_trend.sh's 12 positionals. debug is always Y: the progress
        lines are what the live log shows."""
        p = params
        return [
            "bash",
            self.trend_wrapper_path,
            conn,
            p["target_end"],
            p["win_hours"],
            p["weeks_back"],
            p["top_n"],
            p["inst_num"],
            p["step"],
            p["step_unit"],
            p["template"],
            "Y",
            p["marker_file"],
            p["profile_days"],
        ]

    @staticmethod
    def _single_env(params):
        """Every env knob of the wrapper is set, empty ones too, so nothing
        leaks in from the server's own environment. [env] is not applied: it
        belongs to run_awr_fleet.sh. ARCHIVE stays off: the server tracks and
        prunes the report, not an archive next to it. REPORT is classic: the
        run record, the reuse rule and the toolbar read the findings block,
        which only awr_trend.sql writes."""
        env = dict(os.environ)
        env.update(
            {
                "MARKERS": params["markers"],
                "ECHARTS": params["echarts"],
                "SQLMON": params["sqlmon"],
                "DESIGN": params["design"],
                "DBIDS": params["dbids"],
                "ARCHIVE": "",
                "REPORT": "classic",
                "HISTORY_DAYS": "",
            }
        )
        return env

    def _finalize_single(self, rec, exit_code, timed_out, log_text):
        rec["exit_code"] = exit_code
        if timed_out:
            rec["warnings"].append(
                "run exceeded max_run_minutes=%d and was terminated" % self.config.single.max_run_minutes
            )
        path = records.parse_trend_report_path(log_text)
        full = None
        if path:
            full = paths.safe_report_path(path[len("reports/") :], reports_dir=self.reports_dir)
        if full is not None and full.is_file():
            rec["report_path"] = path
        if exit_code == 0 and rec["report_path"]:
            rec["state"] = records.STATE_SUCCESS
            rec["findings"] = records.read_findings(full)
            rec["db_last"] = records.last_db_time(log_text, (rec["findings"] or {}).get("made_at"))
        else:
            rec["state"] = records.STATE_FAILED
            rec["error"] = _tail_error(exit_code, log_text, what="Report written to:")

    def _run_single(self, job):
        run_id, alias = job["run_id"], job["alias"]
        rec = records.load_record(self.data_dir, run_id)
        if rec is None:
            rec = records.new_record(
                run_id, records.KIND_SINGLE, job["trigger"], alias=alias, params=job["params"]
            )
        rec["state"] = records.STATE_RUNNING
        rec["started_at"] = time.time()
        records.save_record(self.data_dir, rec)
        try:
            # Both again at run time: fleet.conf and the marker file may have
            # changed while the job was queued.
            entries = fleetconf.parse_fleet_conf(self.config.fleet.conf_path)
            if alias not in entries:
                raise NotFoundError("alias '%s' is no longer in fleet.conf" % alias)
            params = config_mod.norm_single_params(job["params"], root=self.cwd)

            log_path_ = records.log_path(self.data_dir, run_id)
            exit_code, timed_out = self._run_subprocess(
                self._single_argv(entries[alias].conn, params),
                self._single_env(params),
                str(log_path_),
                self.config.single.max_run_minutes,
            )
            if self._stop.is_set():
                rec["warnings"].append("run terminated: the server was shutting down")
            try:
                log_text = log_path_.read_text(encoding="utf-8", errors="replace")
            except OSError:
                log_text = ""
            self._finalize_single(rec, exit_code, timed_out, log_text)
        except (fleetconf.FleetConfError, NotFoundError, config_mod.ParamError) as exc:
            rec["state"] = records.STATE_FAILED
            rec["error"] = "not started: %s" % exc
        except Exception as exc:
            # The type only: an exception text could quote the argv, which
            # holds the connect string.
            rec["state"] = records.STATE_FAILED
            rec["error"] = "internal server error running job: %s" % type(exc).__name__
        finally:
            rec["ended_at"] = time.time()
            rec["duration_s"] = rec["ended_at"] - rec["started_at"]
            records.save_record(self.data_dir, rec)

    def _run_probe(self, job):
        run_id, alias = job["run_id"], job["alias"]
        rec = records.load_record(self.data_dir, run_id)
        if rec is None:
            rec = records.new_record(
                run_id, records.KIND_PROBE, job["trigger"], alias=alias, params=job["params"]
            )
        rec["state"] = records.STATE_RUNNING
        rec["started_at"] = time.time()
        records.save_record(self.data_dir, rec)
        cfg = self.config.calendar
        requeue = False
        try:
            entries = fleetconf.parse_fleet_conf(self.config.fleet.conf_path)
            if alias not in entries:
                raise NotFoundError("alias '%s' is no longer in fleet.conf" % alias)
            log_path_ = records.log_path(self.data_dir, run_id)
            exit_code, timed_out = self._run_subprocess(
                [self.sqlplus_path, "-S", "/nolog"],
                dict(os.environ),
                str(log_path_),
                cfg.max_run_minutes,
                stdin_text=snapcal.sqlplus_input(entries[alias].conn, job["params"], cfg.days),
            )
            log_text = log_path_.read_text(encoding="utf-8", errors="replace")
            rec["exit_code"] = exit_code
            try:
                if exit_code != 0:
                    raise snapcal.CalendarError("sqlplus exited %s" % exit_code)
                calendar = snapcal.parse_probe_output(log_text)
            except snapcal.CalendarError as exc:
                if job.get("yield") and not timed_out and not self._stop.is_set():
                    requeue = True
                    return
                if timed_out:
                    rec["warnings"].append(
                        "run exceeded max_run_minutes=%d and was terminated" % cfg.max_run_minutes
                    )
                if self._stop.is_set():
                    rec["warnings"].append("run terminated: the server was shutting down")
                tail = [l for l in log_text.splitlines() if l.strip()][-20:]
                rec["state"] = records.STATE_FAILED
                rec["error"] = "\n".join(["no calendar: %s" % exc] + tail)
                return
            snapcal.save(self.data_dir, alias, calendar, job["params"], rec["started_at"])
            rec["state"] = records.STATE_SUCCESS
            # The calendar is in the cache now: the log keeps the rest.
            _block, rest = snapcal.split_output(log_text)
            rest = [l for l in rest if l.strip()]
            rest.append(
                "%d hours with a snapshot, AWR DBID %s"
                % (sum(1 for h in calendar["hours"] if h[1]), calendar["dbid_list"])
            )
            log_path_.write_text("\n".join(rest) + "\n", encoding="utf-8")
        except (fleetconf.FleetConfError, NotFoundError) as exc:
            rec["state"] = records.STATE_FAILED
            rec["error"] = "not started: %s" % exc
        except FileNotFoundError:
            rec["state"] = records.STATE_FAILED
            rec["error"] = "not started: sqlplus was not found on the server's PATH"
        except Exception as exc:
            rec["state"] = records.STATE_FAILED
            rec["error"] = "internal server error running job: %s" % type(exc).__name__
        finally:
            if requeue:
                rec.update(state=records.STATE_QUEUED, started_at=None, exit_code=None)
                records.save_record(self.data_dir, rec)
                with self._lock:
                    self._submit_locked({k: v for k, v in job.items() if k not in ("yield", "started_wall")})
            else:
                rec["ended_at"] = time.time()
                rec["duration_s"] = rec["ended_at"] - rec["started_at"]
                records.save_record(self.data_dir, rec)

    def _run_job(self, job):
        if job["kind"] == records.KIND_SINGLE:
            self._run_single(job)
            return
        if job["kind"] == records.KIND_PROBE:
            self._run_probe(job)
            return
        run_id = job["run_id"]
        kind = job["kind"]
        alias = job.get("alias")

        rec = records.load_record(self.data_dir, run_id)
        if rec is None:
            rec = records.new_record(run_id, kind, job["trigger"], alias=alias)
        rec["state"] = records.STATE_RUNNING
        rec["started_at"] = time.time()
        records.save_record(self.data_dir, rec)

        log_path_ = records.log_path(self.data_dir, run_id)
        tmp_conf = None
        summary = {"databases": [], "report_path": None, "wrapper_run_id": None}

        try:
            if kind == records.KIND_FLEET:
                conf_path = self.config.fleet.conf_path
                env = self._build_env()
            else:
                try:
                    tmp_conf = self._make_detail_conf(alias)
                except (fleetconf.FleetConfError, KeyError) as exc:
                    rec["state"] = records.STATE_FAILED
                    rec["error"] = "could not prepare detail conf: %s" % exc
                    return
                conf_path = tmp_conf
                # Force per-line honoring: a fleet-wide FLEET_DETAIL=none in
                # [env] must never silently swallow an explicit per-alias
                # regen request.
                env = self._build_env({"FLEET_DETAIL": ""})

            argv = self._fleet_argv(conf_path)
            exit_code, timed_out = self._run_subprocess(
                argv, env, str(log_path_), self.config.fleet.max_run_minutes
            )
            if self._stop.is_set():
                rec["warnings"].append("run terminated: the server was shutting down")

            try:
                log_text = log_path_.read_text(encoding="utf-8", errors="replace")
            except OSError:
                log_text = ""
            summary = records.parse_fleet_summary(log_text)

            if kind == records.KIND_FLEET:
                self._finalize_fleet(rec, exit_code, summary, timed_out, log_text)
            else:
                self._finalize_detail(rec, exit_code, summary, timed_out, alias, log_text)

        except Exception as exc:  # pragma: no cover - last-resort safety net
            rec["state"] = records.STATE_FAILED
            rec["error"] = "internal server error running job: %s" % exc

        finally:
            rec["ended_at"] = time.time()
            if rec.get("started_at"):
                rec["duration_s"] = rec["ended_at"] - rec["started_at"]

            # Clean up a detail run's byproducts BEFORE the final save: a
            # reader polling the record (the UI, the tests) treats the saved
            # terminal state as "done" and must not see the 1-row fleet HTML.
            if kind == records.KIND_DETAIL:
                byproduct = summary.get("report_path")
                if byproduct:
                    bp_path = Path(self.cwd) / byproduct
                    try:
                        if bp_path.is_file():
                            bp_path.unlink()
                    except OSError:
                        pass
                if tmp_conf:
                    try:
                        os.unlink(tmp_conf)
                    except OSError:
                        pass

            records.save_record(self.data_dir, rec)
