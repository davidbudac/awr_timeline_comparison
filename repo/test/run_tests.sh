#!/usr/bin/env bash
#
# repo/test/run_tests.sh [stage...]
# Tests the AWR repository against real databases.  Needs sqlplus, so it is
# not part of tools/check.sh.  Run it from anywhere on the database host.
#
# Stages, in this order (default: all but the last three):
#   install   repo/install.sql: wrong arguments, a run, a second run
#   users     repo/source_user.sql on both sources
#   negative  every refusal of add_source and drop_source; nothing is left behind
#   big       source 1 (a CDB root): added when missing, then pulled to date
#   small     source 2 (a PDB): DROPPED, added, pulled in steps, with a pull
#             that fails halfway, and segment names.  Snapshots the PDB itself has
#             purged since are lost with it
#   gone      a third source GONE, made of views on the history of the PDB: it
#             purges during a pull, and is slow (a second pull and a drop_source
#             while a pull runs); the job is killed in the middle of a batch;
#             snapshots it has lost
#   clock     the purge of a source CLOCK whose clock was wrong for a while: a
#             date in the future and one long ago.  A handful of rows, no pull
#   old       a fourth source OLD, five snapshots of the CDB root with dates of
#             13 and 14 months ago: a pull into months that have no partition yet, a
#             gap announced before the pull, the purge by partition drop, killed
#             halfway and again when only the unused SQL texts are left, a month
#             rewritten, a purge that leaves nothing.  Changes KEEP_DAYS meanwhile
#             and purges every source with the usual value.  4 min, 241 MB
#             of redo on the test database, at most 65 MB in one step
#   jobs      the scheduler jobs, with two new snapshots of the PDB, a source
#             that is disabled and one that does not answer (6 min)
#   verify    repo/verify.sql and repo/status.sql for both, and the counts of
#             status against counts made on the source.  Reads only
#   sqltext   deletes one SQL text of source 1 that no row of its container
#             names: verify must not call it missing
#   isolation each reader sees its own rows only, one name per segment key, and
#             the state of its own source.  Reads only
#   report    source 1: a pull, then the report on the source against the
#             reader's (10 min)
#   report_pdb  the same for source 2; needs T_PDB_ARGS, the report arguments of
#             a window its own snapshots cover, e.g.
#             T_PDB_ARGS="'2026-12-25 02:00' 0.25 3 10 0 0.25 h"
#   fresh     drops AWRREPO, both readers and all history first.  Refused unless
#             T_ERASE=yes; run it alone, then the others.
#
# Environment (defaults fit the project's test database):
#   T_DBA         SYSDBA connect to the root of the test database   "/ as sysdba"
#   T_PDB         PDB that holds the repository, and is source 2    PDB1
#   T_ROOT_SVC    connect descriptor of source 1    //localhost:1521/cdb1.world
#   T_PDB_SVC     connect descriptor of source 2    //localhost:1521/pdb1.world
#   T_TABLESPACE  tablespace of AWRREPO, T_QUOTA its quota    AWRREPO_TS, 1400M
#   T_DAYS        days of history of source 1                               7.99
#   T_ENV         file with the test passwords (0600), made when missing
#                                                                 ~/.awrrepo.env
#   T_ONE         yes: only the first comparison of each report stage (a report
#                 run writes redo too, see repo/README.md)
#   T_OUT         reports and logs of the report stages              ~/awrrepo_out
# The accounts it makes: AWRREPO, AWR_CDB1, AWR_PDB1, C##AWRREPO_SRC,
# AWRREPO_SRC, C##AWRREPO_NEG, C##AWRREPO_CUT, C##AWRREPO_DBA,
# AWRREPO_NEG, AWRREPO_DBA, AWRREPO_GONE, AWR_GONE, C##AWRREPO_OLD and AWR_OLD.
# All from C##AWRREPO_NEG on are dropped again.
set -u
cd "$(dirname "$0")/../.." || exit 2

T_DBA=${T_DBA:-/ as sysdba}
T_PDB=${T_PDB:-PDB1}
T_ROOT_SVC=${T_ROOT_SVC:-//localhost:1521/cdb1.world}
T_PDB_SVC=${T_PDB_SVC:-//localhost:1521/pdb1.world}
T_TABLESPACE=${T_TABLESPACE:-AWRREPO_TS}
T_QUOTA=${T_QUOTA:-1400M}
T_DAYS=${T_DAYS:-7.99}
T_ENV=${T_ENV:-$HOME/.awrrepo.env}
T_OUT=${T_OUT:-$HOME/awrrepo_out}

if [ ! -f "$T_ENV" ]; then
    ( umask 077
      for k in SRC_ROOT_PW SRC_PDB_PW RDR_ROOT_PW RDR_PDB_PW; do echo "$k=Rp_$(openssl rand -hex 10)"; done > "$T_ENV" )
fi
. "$T_ENV"

TMP=$(mktemp -d) || exit 2
KEEP=''   # KEEP_DAYS before a test changed it
trap '[ -z "$KEEP" ] || keep "$KEEP"; rm -rf "$TMP"' EXIT
fail=0 n=0 OUT='' RC=0

# in_repo / in_root <SQL*Plus lines>: runs them as SYSDBA there, output in OUT,
# exit code in RC.  Up to two answers to password prompts in ANS1, ANS2: a
# hidden prompt reads ahead, so the second one is sent a moment later.  CONN is
# another connect string for one call (with in_root: no container switch).
run_sql() {
    printf 'SET FEEDBACK OFF SERVEROUTPUT ON FORMAT WRAPPED LINESIZE 200 PAGESIZE 0 TAB OFF\nWHENEVER SQLERROR EXIT FAILURE\n%s\nEXIT\n' "$1" > "$TMP/s.sql"
    { printf '%s\n' "${ANS1:-}"; [ -z "${ANS2:-}" ] || { sleep 2; printf '%s\n' "$ANS2"; }; } \
        | sqlplus -S -L ${CONN:-$T_DBA} "@$TMP/s.sql" > "$TMP/out" 2>&1
    RC=${PIPESTATUS[1]}
    OUT=$(sed '/^ *$/d' "$TMP/out")
    ANS1='' ANS2=''
}
# SERVEROUTPUT belongs to the container, so it is set again after the switch
in_repo() { run_sql "ALTER SESSION SET CONTAINER = $T_PDB;
SET SERVEROUTPUT ON FORMAT WRAPPED
$1"; }
in_root() { run_sql "$1"; }

ok()   { n=$((n + 1)); echo "ok    $1"; }
bad()  { n=$((n + 1)); fail=$((fail + 1)); echo "FAIL  $1"; printf '%s\n' "$OUT" | tail -15 | sed 's/^/      /'; }
good() { if [ "$RC" -eq 0 ]; then ok "$1"; else bad "$1"; fi; }           # the last call worked
stops() {                                                                 # it stopped with that text
    if [ "$RC" -ne 0 ] && printf '%s\n' "$OUT" | grep -qF -- "$2"; then ok "$1"; else bad "$1 (wanted: $2)"; fi
}
says() { if [ "$RC" -eq 0 ] && printf '%s\n' "$OUT" | grep -qF -- "$2"; then ok "$1"; else bad "$1 (wanted: $2)"; fi; }
is()   { local got; got=$(printf '%s' "$OUT" | tr -d ' \n'); if [ "$RC" -eq 0 ] && [ "$got" = "$2" ]; then ok "$1"; else bad "$1 (wanted: $2)"; fi; }

# add <alias> <connect> <user> <password of the user> [dbid] [days]
add() {
    ANS1=$4 ANS2=${RPW:-$RDR_PDB_PW}
    in_repo "${PRE:-}
@repo/add_source.sql \"$1\" \"$2\" \"$3\" \"${5:-}\" \"${6:-}\""
}
# what a source leaves in the repository: account / registry rows / links / jobs
traces() { in_repo "SELECT (SELECT COUNT(*) FROM dba_users WHERE username = 'AWR_$1') || '/' || (SELECT COUNT(*) FROM awrrepo.src_db WHERE alias = '$1')
 || '/' || (SELECT COUNT(*) FROM dba_db_links WHERE owner = 'AWRREPO' AND db_link LIKE '%AWR\\_SRC\\_$1%' ESCAPE '\\')
 || '/' || (SELECT COUNT(*) FROM dba_scheduler_jobs WHERE owner = 'AWRREPO' AND job_name = 'AWR_PULL_$1') FROM dual;"; }
dbid_of_pdb() { in_repo "SELECT SYS_CONTEXT('USERENV', 'CON_DBID') FROM dual;"; PDB_DBID=$(printf '%s' "$OUT" | tr -d ' \n'); }

st_fresh() {
    [ "${T_ERASE:-}" = yes ] || { echo "stage fresh deletes the repository: set T_ERASE=yes"; exit 2; }
    in_repo "BEGIN
 FOR u IN (SELECT username FROM dba_users WHERE username IN ('AWR_CDB1', 'AWR_PDB1', 'AWRREPO')) LOOP EXECUTE IMMEDIATE 'DROP USER ' || u.username || ' CASCADE'; END LOOP;
END;
/"
    good 'fresh: AWRREPO and its readers dropped'
}

st_install() {
    in_repo '@repo/install.sql';                      stops 'install: no tablespace given' 'usage:'
    in_repo '@repo/install.sql NO_SUCH_TS';           stops 'install: tablespace does not exist' 'NO_SUCH_TS does not exist'
    in_repo "@repo/install.sql $T_TABLESPACE much";   stops 'install: bad quota' 'quota must be'
    in_root "@repo/install.sql $T_TABLESPACE";        stops 'install: refuses the CDB root' 'connect to the PDB'
    in_repo "@repo/install.sql $T_TABLESPACE $T_QUOTA";   says 'install: runs' 'repository installed'
    in_repo "@repo/install.sql $T_TABLESPACE $T_QUOTA";   says 'install: runs again, nothing created twice' 'created, 70 already there'
    in_repo "SELECT authentication_type || (SELECT COUNT(*) FROM dba_sys_privs WHERE grantee = 'AWRREPO') FROM dba_users WHERE username = 'AWRREPO';"
    is 'install: AWRREPO has no login and two system privileges' 'NONE2'
    in_repo "SELECT COUNT(*) FROM dba_dependencies WHERE owner = 'AWRREPO' AND referenced_owner = 'SYS' AND referenced_name LIKE 'DBA\\_HIST\\_%' ESCAPE '\\';"
    is 'install: no object of AWRREPO depends on the AWR of this database' '0'
}

# A DBA who is not SYSDBA cannot grant on the views of SYS: the script must say
# so before it creates the user, and work once he has them WITH GRANT OPTION.
plain_dba() {
    local dba=$1 new=$2 pw=$3 svc=$4 in=$5 u
    for u in "$dba" "$new"; do                                            # an interrupted run
        $in "SELECT COUNT(*) FROM dba_users WHERE username = '$u';"
        [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 0 ] || $in "DROP USER $u;"
    done
    $in "CREATE USER $dba IDENTIFIED BY \"$pw\";
GRANT DBA TO $dba;";                                                      good "source user: a DBA account $dba"
    ANS1=$pw; CONN="$dba/$pw@$svc" in_root "@repo/source_user.sql $new";  stops 'source user: a DBA without SYSDBA is told so' 'AS SYSDBA'
    $in "SELECT COUNT(*) FROM dba_users WHERE username = '$new';";        is 'source user: no half-made account is left' '0'
    $in "BEGIN FOR v IN (SELECT table_name AS n FROM dba_tab_privs WHERE grantee = '${6}' AND owner = 'SYS' AND privilege = 'SELECT') LOOP
 EXECUTE IMMEDIATE 'GRANT SELECT ON sys.' || v.n || ' TO $dba WITH GRANT OPTION'; END LOOP; END;
/"
    ANS1=$pw; CONN="$dba/$pw@$svc" in_root "@repo/source_user.sql $new";  says 'source user: a DBA with the grant option can run it' 'is ready in'
    $in "DROP USER $new;
DROP USER $dba;";                                                         good 'source user: both dropped again'
}

st_users() {
    ANS1=$SRC_ROOT_PW; in_root '@repo/source_user.sql C##AWRREPO_SRC';   says 'source user in the root' 'with CONTAINER_DATA = ALL'
    ANS1=$SRC_PDB_PW;  in_repo '@repo/source_user.sql AWRREPO_SRC';      says 'source user in the PDB' 'is ready in'
    in_root '@repo/source_user.sql AWRREPO_SRC';                         stops 'source user: a local name in the root' 'must start with C##'
    in_repo '@repo/source_user.sql';                                     stops 'source user: no name' 'usage:'
    plain_dba AWRREPO_DBA AWRREPO_NEG "$SRC_PDB_PW" "$T_PDB_SVC" in_repo AWRREPO_SRC
    plain_dba 'C##AWRREPO_DBA' 'C##AWRREPO_NEG' "$SRC_ROOT_PW" "$T_ROOT_SVC" in_root 'C##AWRREPO_SRC'
    in_root "SELECT COUNT(*) FROM v\$sqlarea WHERE INSTR(sql_text, 'awr_typed_' || 'password') > 0;"
    is 'the typed passwords are not in V$SQL' '0'
}

st_negative() {
    local neg='C##AWRREPO_NEG'
    dbid_of_pdb
    # NEG1 is an alias that never gets registered
    add '1X' "$T_PDB_SVC" AWRREPO_SRC "$SRC_PDB_PW";                     stops 'add: bad alias' 'alias must be'
    add NEG1 "$T_PDB_SVC" AWRREPO_SRC wrong;                             stops 'add: wrong password' 'the link does not work: ORA-01017'
    add NEG1 "${T_PDB_SVC%/*}/no_such_service" AWRREPO_SRC "$SRC_PDB_PW"; stops 'add: unknown service' 'the link does not work: ORA-12514'
    add NEG1 "$T_PDB_SVC" AWRREPO_SRC "$SRC_PDB_PW";                     stops 'add: a PDB with two histories lists them and asks' 'the source shows 2 histories'
    if printf '%s\n' "$OUT" | grep -q "DBID $PDB_DBID .*own history of $T_PDB"; then ok 'add: the list names the own history'; else bad 'add: the list names the own history'; fi
    add NEG1 "$T_PDB_SVC" AWRREPO_SRC "$SRC_PDB_PW" 4711;                stops 'add: a DBID the source does not have' 'no snapshot of DBID 4711'
    add NEG1 "$T_PDB_SVC" AWRREPO_SRC "$SRC_PDB_PW" abc;                 stops 'add: DBID is no number' 'must be numbers'

    ANS1=$SRC_ROOT_PW; in_root "@repo/source_user.sql $neg";              good 'add: a second source user for the next cases'
    in_root "ALTER USER $neg SET CONTAINER_DATA = DEFAULT CONTAINER = CURRENT;"
    add NEG1 "$T_ROOT_SVC" "$neg" "$SRC_ROOT_PW";                         stops 'add: a root user without CONTAINER_DATA' 'it lacks CONTAINER_DATA'
    in_root "REVOKE SELECT ON sys.dba_hist_osstat FROM $neg CONTAINER = CURRENT;"
    add NEG1 "$T_ROOT_SVC" "$neg" "$SRC_ROOT_PW";                         stops 'add: a missing grant is named' 'DBA_HIST_OSSTAT: ORA-00942'
    in_root "DROP USER $neg;";                                           good 'add: that user is dropped again'

    in_repo 'ALTER TABLE awrrepo.dba_hist_service_name RENAME COLUMN service_name TO service_name_t;'
    add NEG1 "$T_PDB_SVC" AWRREPO_SRC "$SRC_PDB_PW" "$PDB_DBID";          stops 'add: a column only the source has' 'DBA_HIST_SERVICE_NAME.SERVICE_NAME: only on the source'
    if printf '%s\n' "$OUT" | grep -q 'SERVICE_NAME_T: only in the repository'; then ok 'add: a column only the repository has'; else bad 'add: a column only the repository has'; fi
    in_repo 'ALTER TABLE awrrepo.dba_hist_service_name RENAME COLUMN service_name_t TO service_name;'; good 'add: column renamed back'
    traces NEG1; is 'add: no refusal left anything behind' '0/0/0/0'

    in_repo "DECLARE d DATE := SYSDATE; BEGIN
 DBMS_OUTPUT.PUT_LINE(NVL(awrrepo.awr_admin.clock_warning(d, d + 2/1440), 'none') || ';' || awrrepo.awr_admin.clock_warning(d, d - 1/24)); END;
/"
    says 'add: clocks 2 minutes apart are fine, 60 minutes warn' "none;WARNING: the source's clock is 60 minutes behind"

    # not with the PDB: its global name is also that of the repository
    NLS_LANG=GERMAN_GERMANY.AL32UTF8 in_repo "ALTER SESSION SET GLOBAL_NAMES = TRUE;
DECLARE v VARCHAR2(261); BEGIN v := awrrepo.awr_admin.create_link('NEG1', 'C##AWRREPO_SRC', '$SRC_ROOT_PW', '$T_ROOT_SVC');
 awrrepo.awr_admin.drop_link(v); DBMS_OUTPUT.PUT_LINE('link ' || v); END;
/"
    says 'link: GLOBAL_NAMES = TRUE in a German session' '@AWR_SRC_NEG1'
    traces NEG1; is 'link: dropped again' '0/0/0/0'

    in_repo '@repo/drop_source.sql NO_SUCH FORCE';                        stops 'drop: unknown alias' 'there is no source NO_SUCH'
    in_repo "EXEC awrrepo.awr_pull.pull('NO_SUCH')";                      stops 'pull: unknown alias' 'there is no source NO_SUCH'
}

st_big() {
    in_repo "SELECT COUNT(*) FROM awrrepo.src_db WHERE alias = 'CDB1';"
    if [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 0 ]; then
        RPW=$RDR_ROOT_PW add CDB1 "$T_ROOT_SVC" C##AWRREPO_SRC "$SRC_ROOT_PW" '' "$T_DAYS";  says 'root source: added' 'source CDB1 added'
    fi
    in_repo "EXEC awrrepo.awr_pull.pull('CDB1')";                         says 'root source: pulled' 'CDB1: '
    printf '%s\n' "$OUT" | tail -1 | sed 's/^/      /'
    dbid_of_pdb
    add CDB1 "$T_ROOT_SVC" C##AWRREPO_SRC "$SRC_ROOT_PW";                 stops 'add: an alias that is registered' 'already registered'
    in_repo "SELECT TO_CHAR(dbid) FROM awrrepo.src_db WHERE alias = 'CDB1';"
    add NEG1 "$T_PDB_SVC" AWRREPO_SRC "$SRC_PDB_PW" "$(printf '%s' "$OUT" | tr -d ' \n')"
    stops 'add: a history that is registered under another alias' 'already registered as source CDB1'
}

# the counts of the PDB source: snapshots / last_snap_id / SYSSTAT snapshots
small_state() { in_repo "SELECT (SELECT COUNT(*) FROM awrrepo.dba_hist_snapshot x WHERE x.dbid = d.dbid) || '/' || last_snap_id || '/'
 || (SELECT COUNT(DISTINCT snap_id) FROM awrrepo.dba_hist_sysstat x WHERE x.dbid = d.dbid) FROM awrrepo.src_db d WHERE alias = 'PDB1';"; }

# pull_slowly <view>: a real pull of GONE in the background, which waits when it
# reads that view; meanwhile nothing else may work on the source.  Then OUT and
# RC are those of the pull.
pull_slowly() {
    local g=AWRREPO_GONE i left=1 pid
    in_repo "INSERT INTO $g.nap VALUES ('$1', 25);
COMMIT;"
    printf 'SET SERVEROUTPUT ON\nALTER SESSION SET CONTAINER = %s;\nSET SERVEROUTPUT ON\nWHENEVER SQLERROR EXIT FAILURE\n%s\nEXIT\n' "$T_PDB" "$2" > "$TMP/bg.sql"
    sqlplus -S -L $T_DBA "@$TMP/bg.sql" > "$TMP/bg.out" 2>&1 & pid=$!
    for i in $(seq 60); do
        in_repo "SELECT COUNT(*) FROM $g.nap;"
        left=$(printf '%s' "$OUT" | tr -d ' \n')
        [ "$left" != 0 ] || break
        sleep 1
    done
    [ "$left" = 0 ] || bad "busy: the pull never read $1"
    in_repo '@repo/drop_source.sql GONE FORCE';                           stops "busy ($1): drop_source is refused while a pull runs" 'a pull of GONE is running'
    in_repo "EXEC awrrepo.awr_pull.pull('GONE')";                         stops "busy ($1): so is a second pull" 'another pull of GONE is running'
    traces GONE;                                                          is "busy ($1): account, registry row, link and job are still there" '1/1/1/1'
    if kill -0 "$pid" 2>/dev/null; then ok "busy ($1): the pull was running all that time"; else bad "busy ($1): the pull ended too early to test this"; fi
    wait "$pid"; RC=$?
    OUT=$(sed '/^ *$/d' "$TMP/bg.out")
}

# The scheduler job of a source must not step into a stage that counts pulls.
job_off() { in_repo "EXEC DBMS_SCHEDULER.DISABLE('AWRREPO.AWR_PULL_$1')"; }
job_on()  { in_repo "EXEC DBMS_SCHEDULER.ENABLE('AWRREPO.AWR_PULL_$1')"; }
# run_job <alias>: the job, in a session of the scheduler; then waits for the
# pull it makes.  OUT is "status/message/last_error" of that pull.
run_job() {
    local id i
    in_repo "SELECT NVL(MAX(pull_id), 0) FROM awrrepo.pull_log;"; id=$(printf '%s' "$OUT" | tr -d ' \n')
    in_repo "EXEC DBMS_SCHEDULER.RUN_JOB('AWRREPO.AWR_PULL_$1', FALSE)"
    [ "$RC" -eq 0 ] || { bad "job of $1 started"; return; }
    for i in $(seq "${2:-60}"); do
        in_repo "SELECT p.status || '/' || p.message || '/' || d.last_error FROM awrrepo.pull_log p JOIN awrrepo.src_db d ON d.alias = p.alias
 WHERE p.alias = '$1' AND p.pull_id > $id AND p.status <> 'RUNNING' ORDER BY p.pull_id FETCH FIRST 1 ROW ONLY;"
        [ -z "$OUT" ] || return
        sleep 1
    done
    OUT='no pull was logged'
}

# hold <seconds> <SQL>: a session that runs the SQL and keeps its transaction
# open.  let_go ends it (the server process outlives its sqlplus).
hold() {
    printf 'ALTER SESSION SET CONTAINER = %s;\nSET SERVEROUTPUT ON\nWHENEVER SQLERROR EXIT FAILURE\nEXEC DBMS_APPLICATION_INFO.SET_MODULE('"'AWRREPO_TEST_HOLD', NULL"')\n%s\nPROMPT held\nEXEC DBMS_SESSION.SLEEP(%s)\nROLLBACK;\nEXIT\n' "$T_PDB" "$2" "$1" > "$TMP/hold.sql"
    sqlplus -S -L $T_DBA "@$TMP/hold.sql" > "$TMP/hold.out" 2>&1 & HOLD=$!
    local i
    for i in $(seq 30); do ! grep -q held "$TMP/hold.out" || return 0; sleep 1; done
    OUT=$(cat "$TMP/hold.out"); bad "test: a session that holds a lock"
}
let_go() { kill_session AWRREPO_TEST_HOLD; wait "$HOLD" 2>/dev/null; }

# kill_session <module> [condition]: waits for that session, kills it, and
# waits until it is gone.  ORA-00031: marked for kill, it dies a moment later.
kill_session() {
    in_repo "DECLARE v_n PLS_INTEGER := 0; marked EXCEPTION; PRAGMA EXCEPTION_INIT(marked, -31); BEGIN
 FOR i IN 1 .. 60 LOOP
  FOR x IN (SELECT sid, serial# FROM v\$session WHERE module = '$1' ${2:-}) LOOP
   v_n := v_n + 1;
   BEGIN EXECUTE IMMEDIATE 'ALTER SYSTEM KILL SESSION ''' || x.sid || ',' || x.serial# || ''' IMMEDIATE'; EXCEPTION WHEN marked THEN NULL; END;
  END LOOP;
  EXIT WHEN v_n > 0; DBMS_SESSION.SLEEP(1);
 END LOOP; DBMS_OUTPUT.PUT_LINE('killed ' || v_n);
 FOR i IN 1 .. 60 LOOP SELECT COUNT(*) INTO v_n FROM v\$session WHERE module = '$1'; EXIT WHEN v_n = 0; DBMS_SESSION.SLEEP(1); END LOOP;
 IF v_n > 0 THEN RAISE_APPLICATION_ERROR(-20000, 'session still there'); END IF; END;
/"
}

# purge_until_lock <table>: a purge of OLD in the background, which then waits
# for the lock this takes on the table.  PURGE is its process.
purge_until_lock() {
    hold 90 "LOCK TABLE awrrepo.$1 IN SHARE MODE;"
    printf 'ALTER SESSION SET CONTAINER = %s;\nWHENEVER SQLERROR EXIT FAILURE\nEXEC awrrepo.awr_purge.purge('"'OLD'"')\nEXIT\n' "$T_PDB" > "$TMP/bg.sql"
    sqlplus -S -L $T_DBA "@$TMP/bg.sql" > "$TMP/bg.out" 2>&1 & PURGE=$!
}

# kill_waiting <module>: kills it while it waits for a table lock, in the
# middle of its work.
kill_waiting() { kill_session "$1" "AND event LIKE 'enq: TM%' AND state = 'WAITING'"; }

# rows_of <dbid> <condition on SNAP_ID>: rows in all tables that carry snapshots
rows_of() {
    in_repo "DECLARE n NUMBER; t NUMBER := 0; BEGIN FOR x IN (SELECT table_name FROM awrrepo.repo_tables WHERE kind IN ('SNAPSHOT', 'STAT', 'ASH')) LOOP
 EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM awrrepo.' || x.table_name || ' WHERE dbid = $1 AND snap_id $2' INTO n; t := t + n; END LOOP; DBMS_OUTPUT.PUT_LINE(t); END;
/"
    ROWS=$(printf '%s' "$OUT" | tr -d ' \n')
}

# A source that is not the PDB itself but views on its history (see
# repo/test/vanish_source.sql): it can lose snapshots, and be slow.
G=AWRREPO_GONE
st_gone() {
    dbid_of_pdb
    G_DBID=$((PDB_DBID + 1))
    in_repo "SELECT COUNT(*) FROM dba_hist_snapshot WHERE dbid = $PDB_DBID;"
    if [ "$(printf '%s' "$OUT" | tr -d ' \n')" -lt 7 ]; then bad "gone: the PDB needs 7 snapshots of its own (it has these)"; return; fi
    # an interrupted run; the account first, it can own a trigger on the texts
    in_repo "SELECT COUNT(*) FROM dba_users WHERE username = '$G';"
    [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 0 ] || in_repo "DROP USER $G CASCADE;"
    traces GONE
    [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 0/0/0/0 ] || in_repo '@repo/drop_source.sql GONE FORCE'
    ANS1=$SRC_PDB_PW; in_repo "@repo/source_user.sql $G";                 good 'gone: account for a source that purges'
    in_repo "ALTER USER $G QUOTA 1M ON $T_TABLESPACE DEFAULT TABLESPACE $T_TABLESPACE;
@repo/test/vanish_source.sql $G $PDB_DBID $G_DBID";                       says 'gone: its views' '24 views'
    add GONE "$T_PDB_SVC" $G "$SRC_PDB_PW" "$G_DBID";                     says 'gone: source added' 'source GONE added'
    traces GONE;                                                          is 'add: account, registry row, link and job are there' '1/1/1/1'
    in_repo "SELECT CASE WHEN (SELECT COUNT(*) FROM awrrepo.src_instance WHERE dbid = $G_DBID) = 1 AND (SELECT COUNT(*) FROM awrrepo.src_users WHERE dbid = $G_DBID) > 0 THEN 'filled' END FROM dual;"
    is 'add: V$INSTANCE and ALL_USERS are filled before the first pull' 'filled'
    in_repo "EXEC DBMS_SCHEDULER.RUN_JOB('AWRREPO.AWR_PULL_GONE', TRUE)"; good 'job: runs before the first pull'
    in_repo "SELECT COUNT(*) FROM awrrepo.pull_log WHERE alias = 'GONE';"; is 'job: and leaves the first pull to the DBA' '0'
    in_repo '@repo/status.sql GONE QUICK';                                says 'status: says that the job waits' 'The job waits for the first pull'
    job_off GONE

    # --- a purge on the source during a pull: the batch must not be stored
    in_repo "INSERT INTO $G.doomed SELECT MAX(snap_id) KEEP (DENSE_RANK FIRST ORDER BY TRUNC(CAST(end_interval_time AS DATE))) FROM sys.dba_hist_snapshot WHERE dbid = $PDB_DBID;
COMMIT;"
    pull_slowly DBA_HIST_SYS_TIME_MODEL "EXEC awrrepo.awr_pull.pull('GONE', 1)";  stops 'purge: a snapshot that vanishes during the pull stops it' 'changed on the source during the pull'
    in_repo "SELECT (SELECT COUNT(*) FROM $G.gone) || '/' || (SELECT COUNT(*) FROM awrrepo.dba_hist_snapshot WHERE dbid = $G_DBID) || '/' || (SELECT COUNT(*) FROM awrrepo.dba_hist_sysstat WHERE dbid = $G_DBID)
 || '/' || (SELECT MAX(status) KEEP (DENSE_RANK LAST ORDER BY pull_id) FROM awrrepo.pull_log WHERE alias = 'GONE') FROM dual;"
    is 'purge: nothing of the batch is stored' '1/0/0/FAILED'
    # the next pull finds two snapshots, the later ones are hidden for now
    in_repo "INSERT INTO $G.gone SELECT snap_id FROM (SELECT snap_id, ROW_NUMBER() OVER (ORDER BY snap_id) AS rn FROM $G.dba_hist_snapshot) WHERE rn > 2;
COMMIT;"
    pull_slowly DBA_HIST_SQLTEXT "EXEC awrrepo.awr_pull.pull('GONE')";    says 'purge: the next pull goes on with what is left' 'GONE: '
    in_repo "SELECT CASE WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(CASE WHEN EXISTS (SELECT 1 FROM awrrepo.dba_hist_sysstat a WHERE a.dbid = x.dbid AND a.snap_id = x.snap_id)
 AND EXISTS (SELECT 1 FROM awrrepo.dba_hist_system_event a WHERE a.dbid = x.dbid AND a.snap_id = x.snap_id)
 AND EXISTS (SELECT 1 FROM awrrepo.dba_hist_pgastat a WHERE a.dbid = x.dbid AND a.snap_id = x.snap_id) THEN 1 END) THEN 'whole' END FROM awrrepo.dba_hist_snapshot x WHERE dbid = $G_DBID;"
    is 'purge: every stored snapshot is whole' 'whole'
    in_repo "@repo/verify.sql GONE";                                      good 'purge: verify finds the source and the repository equal'

    gone_hangs
    gone_killed
    gone_hole
    in_repo '@repo/drop_source.sql GONE FORCE';                           says 'gone: source removed' 'source GONE removed'
    traces GONE;                                                          is 'drop: no account, registry row, link or job is left' '0/0/0/0'
    in_repo "DROP USER $G CASCADE;";                                      good 'gone: account dropped again'
}

# A pull that hangs: its lock is held and its log row is 4 hours old.
gone_hangs() {
    in_repo "INSERT INTO awrrepo.pull_log (alias, dbid, started, status) VALUES ('GONE', $G_DBID, SYSDATE - 4.1/24, 'RUNNING');
COMMIT;"
    hold 60 "SELECT alias FROM awrrepo.src_lock WHERE alias = 'GONE' FOR UPDATE;"
    in_repo '@repo/status.sql GONE QUICK';                                says 'hangs: status warns of a pull that has been running for hours' 'WARNING    that is 4 hours ago'
    let_go
    in_repo '@repo/status.sql GONE QUICK'
    if printf '%s\n' "$OUT" | grep -q '^CUT OFF' && ! printf '%s\n' "$OUT" | grep -q '^WARNING'; then ok 'hangs: not of one whose session is gone'; else bad 'hangs: not of one whose session is gone'; fi
    in_repo "DELETE FROM awrrepo.pull_log WHERE alias = 'GONE' AND status = 'RUNNING';
COMMIT;"
}

# The job's session is killed while its transaction has filled 11 of 20 tables.
gone_killed() {
    local last
    in_repo "DELETE FROM $G.gone WHERE snap_id = (SELECT MIN(snap_id) FROM $G.gone WHERE snap_id > (SELECT last_snap_id FROM awrrepo.src_db WHERE alias = 'GONE'));
COMMIT;"
    in_repo "SELECT last_snap_id FROM awrrepo.src_db WHERE alias = 'GONE';"; last=$(printf '%s' "$OUT" | tr -d ' \n')
    hold 90 'LOCK TABLE awrrepo.dba_hist_tempstatxs IN ROW EXCLUSIVE MODE;'
    in_repo "EXEC DBMS_SCHEDULER.RUN_JOB('AWRREPO.AWR_PULL_GONE', FALSE)"; good 'killed: the job starts'
    kill_waiting 'AWR_PULL GONE';                                         says 'killed: its session, in the middle of the batch' 'killed 1'
    in_repo "SELECT action_ FROM (SELECT status AS action_ FROM awrrepo.pull_log WHERE alias = 'GONE' ORDER BY pull_id DESC) WHERE ROWNUM = 1;"
    is 'killed: the log still says RUNNING' 'RUNNING'
    in_repo '@repo/status.sql GONE QUICK';                                says 'killed: status knows better' 'CUT OFF    the pull started'
    let_go
    rows_of "$G_DBID" "> $last";                                          is 'killed: no row of the batch is there' '0'
    in_repo "SELECT last_snap_id FROM awrrepo.src_db WHERE alias = 'GONE';"; is 'killed: the bound has not moved' "$last"
    run_job GONE;                                                         is 'killed: the next run of the job works' 'OK//'
    in_repo "SELECT (SELECT COUNT(DISTINCT snap_id) FROM awrrepo.dba_hist_snapshot WHERE dbid = $G_DBID AND snap_id > $last) || '/' || (SELECT COUNT(*) FROM awrrepo.pull_log WHERE alias = 'GONE' AND status = 'KILLED') FROM dual;"
    is 'killed: it took the snapshot, and the log has the kill' '1/1'
    in_repo "@repo/verify.sql GONE";                                      good 'killed: no row is missing'
    no_doubles "$G_DBID" GONE
}

# no_doubles <dbid> <alias>: looks at the rows, not at the unique indexes
no_doubles() {
    in_repo "DECLARE n NUMBER; t NUMBER := 0; BEGIN FOR x IN (SELECT table_name, key_cols FROM awrrepo.repo_tables) LOOP
 EXECUTE IMMEDIATE 'SELECT /*+ FULL(r) */ COUNT(*) FROM (SELECT /*+ FULL(r) */ 1 FROM awrrepo.' || x.table_name || ' r WHERE dbid = $1 GROUP BY ' || x.key_cols || ' HAVING COUNT(*) > 1)' INTO n; t := t + n; END LOOP; DBMS_OUTPUT.PUT_LINE(t); END;
/"
    is "$2: no key is there twice" '0'
}

gone_hole() {
    # the newest one comes back, those between are purged and were never pulled
    in_repo "DELETE FROM $G.gone WHERE snap_id = (SELECT MAX(snap_id) FROM $G.gone);
COMMIT;"
    in_repo "SELECT CASE WHEN (SELECT MAX(snap_id) FROM $G.dba_hist_snapshot) > last_snap_id + 1 THEN 'hole' END FROM awrrepo.src_db WHERE alias = 'GONE';"
    is 'hole: the source has purged snapshots that were not pulled' 'hole'
    in_repo '@repo/status.sql GONE QUICK';                                says 'hole: status warns before the next pull' 'before they were pulled: '
    in_repo "EXEC awrrepo.awr_pull.pull('GONE')";                         says 'hole: the pull says so' 'WARNING: GAP: the source no longer has'
    in_repo "SELECT CASE WHEN message LIKE 'GAP: the source no longer has%' THEN status END FROM awrrepo.pull_log WHERE pull_id = (SELECT MAX(pull_id) FROM awrrepo.pull_log WHERE alias = 'GONE');"
    is 'hole: the log says so' 'GAP'
    in_repo '@repo/status.sql GONE';                                      says 'hole: status shows it' 'HOLE       snapshots '
    # the source loses the last pulled snapshot: that is no difference
    in_repo "INSERT INTO $G.gone SELECT MAX(snap_id) FROM awrrepo.dba_hist_snapshot WHERE dbid = $G_DBID;
COMMIT;"
    in_repo "@repo/verify.sql GONE";                                      good 'verify: a snapshot the source has dropped since is no difference'
    # a row too many, a row too few
    in_repo "INSERT INTO awrrepo.dba_hist_osstat (snap_id, dbid, instance_number, stat_id, stat_name, value, con_dbid, con_id, repo_date)
 SELECT first_snap_id, dbid, 1, -1, 'TEST', 0, 0, 0, TRUNC(last_end_time) FROM awrrepo.src_db WHERE alias = 'GONE';
COMMIT;"
    in_repo "@repo/verify.sql GONE";                                      stops 'verify: a row too many is reported' 'differ from the source'
    in_repo '@repo/status.sql GONE';                                      says 'status: too' '1 TABLES DIFFER FROM THE SOURCE'
    in_repo "DELETE FROM awrrepo.dba_hist_osstat WHERE dbid = $G_DBID AND stat_id = -1;
DELETE FROM awrrepo.dba_hist_pgastat WHERE dbid = $G_DBID AND snap_id = (SELECT first_snap_id FROM awrrepo.src_db WHERE alias = 'GONE') AND ROWNUM = 1;
COMMIT;"
    in_repo "@repo/verify.sql GONE";                                      stops 'verify: a row too few is reported' 'differ from the source'
}

# keep <days>: the retention.
keep() { in_repo "UPDATE awrrepo.repo_setting SET keep_days = $1;
COMMIT;"; }

# readers <alias>: repo/reader_views.sql
readers() {
    in_repo "@repo/reader_views.sql $1";                                  says 'reader views: made again' "AWR_$1: 28 views"
    in_repo '@repo/reader_views.sql NO_SUCH';                             stops 'reader views: unknown alias' 'there is no source NO_SUCH'
}

# sums "<dbid> <last snapshot> <reports up to>" lines: rows and a checksum of the
# keys per source and table with history; with a last snapshot of 9999 the SQL
# texts too.  Something else than counts shows a row that took another's place.
sums() {
    in_repo "DECLARE
 PROCEDURE p(p_dbid NUMBER, p_last NUMBER, p_upto VARCHAR2) IS n NUMBER; h NUMBER; BEGIN
  FOR x IN (SELECT table_name, kind, key_cols FROM awrrepo.repo_tables WHERE kind IN ('SNAPSHOT', 'STAT', 'ASH', 'REPORTS') OR (kind = 'SQLTEXT' AND p_last = 9999) ORDER BY load_no) LOOP
   EXECUTE IMMEDIATE 'SELECT COUNT(*), SUM(ORA_HASH(' || REPLACE(x.key_cols, ', ', '||''|''||') || ')) FROM awrrepo.' || x.table_name || ' WHERE dbid = :1 AND '
    || CASE x.kind WHEN 'REPORTS' THEN 'generation_time <= TO_DATE(:2, ''YYYYMMDDHH24MI'')' WHEN 'SQLTEXT' THEN ':2 IS NOT NULL' ELSE 'snap_id <= :2' END
    INTO n, h USING p_dbid, CASE x.kind WHEN 'REPORTS' THEN p_upto ELSE TO_CHAR(p_last) END;
   DBMS_OUTPUT.PUT_LINE(p_dbid || ' ' || x.table_name || ' ' || n || ' ' || h);
  END LOOP; END;
BEGIN
$(while read -r d l u; do echo " p($d, $l, '$u');"; done <<< "$1")
END;
/"
}

# old_shows <snapshot...>: the source OLD has these
O='C##AWRREPO_OLD'
old_shows() { in_root "UPDATE $O.snap_map SET shown = CASE WHEN new_id IN ($1) THEN 'Y' ELSE 'N' END;
COMMIT;"; }
# old_parts <first> <before> [condition]: monthly partitions of these months, both
# counted from the month of the cut date; "tables/partitions"
old_parts() { in_repo "DECLARE t PLS_INTEGER := 0; n PLS_INTEGER := 0; b PLS_INTEGER; d DATE; c DATE := TRUNC(SYSDATE - 400, 'MM'); BEGIN
 FOR x IN (SELECT table_name FROM awrrepo.repo_tables WHERE kind IN ('STAT', 'ASH', 'REPORTS')) LOOP b := n;
  FOR p IN (SELECT high_value FROM dba_tab_partitions WHERE table_owner = 'AWRREPO' AND table_name = x.table_name AND partition_name <> 'P_FIRST' ${3:-}) LOOP
   d := ADD_MONTHS(TO_DATE(REGEXP_SUBSTR(p.high_value, '[0-9]{4}-[0-9][0-9]-[0-9][0-9]'), 'YYYY-MM-DD'), -1);
   IF d >= ADD_MONTHS(c, $1) AND d < ADD_MONTHS(c, $2) THEN n := n + 1; END IF;
  END LOOP; IF n > b THEN t := t + 1; END IF; END LOOP; DBMS_OUTPUT.PUT_LINE(t || '/' || n); END;
/"; }
# old_sweep <first> <before>: drops the months, counted as above, where they are
# empty, as an interrupted run leaves them
old_sweep() { in_repo "ALTER SESSION SET ddl_lock_timeout = 60;
DECLARE n NUMBER; d DATE; c DATE := TRUNC(SYSDATE - 400, 'MM'); BEGIN
 FOR p IN (SELECT table_name, partition_name, high_value FROM dba_tab_partitions WHERE table_owner = 'AWRREPO' AND partition_name <> 'P_FIRST') LOOP
  d := ADD_MONTHS(TO_DATE(REGEXP_SUBSTR(p.high_value, '[0-9]{4}-[0-9][0-9]-[0-9][0-9]'), 'YYYY-MM-DD'), -1);
  IF d >= ADD_MONTHS(c, $1) AND d < ADD_MONTHS(c, $2) THEN
   EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM awrrepo.' || p.table_name || ' PARTITION (' || p.partition_name || ') WHERE ROWNUM = 1' INTO n;
   IF n = 0 THEN EXECUTE IMMEDIATE 'ALTER TABLE awrrepo.' || p.table_name || ' DROP PARTITION ' || p.partition_name; END IF;
  END IF; END LOOP; END;
/"; }
old_log() { in_repo "SELECT LISTAGG(status, ',') WITHIN GROUP (ORDER BY purge_id) FROM awrrepo.purge_log WHERE alias = 'OLD';"; }
old_add() { add OLD "$T_ROOT_SVC" "$O" "$SRC_ROOT_PW" "$O_DBID";         says 'old: source added' 'source OLD added'; job_off OLD; }

# A retention that ends after its last snapshot: nothing may be left.
old_all_gone() {
    keep 31
    in_repo "EXEC awrrepo.awr_purge.purge('OLD')";                        says 'emptied: a purge of every snapshot' 'OLD: 3 snapshots before'
    in_repo "SELECT NVL(TO_CHAR(first_snap_id), 'empty') || '/' || last_snap_id FROM awrrepo.src_db WHERE alias = 'OLD';"
    is 'emptied: FIRST_SNAP_ID is empty, the bound of the next pull stays' 'empty/1006'
    sums "$O_DBID 9999 $(date +%Y%m%d%H%M)"
    if [ "$RC" -eq 0 ] && ! printf '%s\n' "$OUT" | grep -qv ' 0 *$'; then ok 'emptied: no row is left, no text either'; else bad 'emptied: no row is left, no text either'; fi
    in_repo '@repo/status.sql OLD QUICK';                                 says 'emptied: status works' 'snapshots  0'
    old_parts -14 3;                                                      is 'emptied: and no partition of its months' '0/0'
    keep "$KEEP"
    in_repo '@repo/drop_source.sql OLD FORCE';                            says 'emptied: source removed' 'source OLD removed'
}

drop_keep_trigger() { in_repo "DECLARE none EXCEPTION; PRAGMA EXCEPTION_INIT(none, -4080);
BEGIN EXECUTE IMMEDIATE 'DROP TRIGGER system.awrrepo_test_keep'; EXCEPTION WHEN none THEN NULL; END;
/"; }

# The source CLOCK is a registry row and a few snapshots, each with one row of
# OSSTAT; no link, no reader, no job.
K_DBID=4712
clock_clear() {
    in_repo "DELETE FROM awrrepo.dba_hist_osstat WHERE dbid = $K_DBID;
DELETE FROM awrrepo.dba_hist_snapshot WHERE dbid = $K_DBID;
DELETE FROM awrrepo.purge_log WHERE alias = 'CLOCK';
DELETE FROM awrrepo.src_db WHERE alias = 'CLOCK';
DELETE FROM awrrepo.src_lock WHERE alias = 'CLOCK';
COMMIT;"
    [ "$RC" -ne 0 ] || old_sweep -14 0
    [ "$RC" -ne 0 ] || old_sweep 100 200
}
# clock_snap <snapshot> <begin, with C for the cut date>
clock_snap() { in_repo "DECLARE c DATE := awrrepo.awr_admin.cut_date; b DATE; BEGIN
 b := $2;
 INSERT INTO awrrepo.dba_hist_snapshot (snap_id, dbid, instance_number, startup_time, begin_interval_time, end_interval_time) VALUES ($1, $K_DBID, 1, b, b, b + 1/24);
 INSERT INTO awrrepo.dba_hist_osstat (snap_id, dbid, instance_number, stat_id, stat_name, value, con_dbid, con_id, repo_date) VALUES ($1, $K_DBID, 1, 0, 'x', 0, 0, 0, TRUNC(b + 1/24));
 UPDATE awrrepo.src_db SET last_snap_id = $1 WHERE alias = 'CLOCK';
 COMMIT; END;
/"; [ "$RC" -eq 0 ] || bad "clock: snapshot $1"; }
clock_left() { in_repo "SELECT (SELECT LISTAGG(snap_id, ',') WITHIN GROUP (ORDER BY snap_id) FROM awrrepo.dba_hist_snapshot WHERE dbid = $K_DBID) || '/'
 || (SELECT LISTAGG(snap_id, ',') WITHIN GROUP (ORDER BY snap_id) FROM awrrepo.dba_hist_osstat WHERE dbid = $K_DBID) FROM dual;"; }

st_clock() {
    in_repo 'SELECT keep_days FROM awrrepo.repo_setting;';                is 'clock: the test needs KEEP_DAYS = 400' 400
    [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 400 ] || return
    clock_clear;                                                          good 'clock: nothing left of an earlier run'
    in_repo "INSERT INTO awrrepo.src_lock (alias) VALUES ('CLOCK');
INSERT INTO awrrepo.src_db (alias, dbid, src_dbid, src_con_dbid, src_con_id, src_con_name, db_name, db_link, reader)
VALUES ('CLOCK', $K_DBID, $K_DBID, $K_DBID, 0, 'X', 'CLOCK', 'NONE', 'AWR_CLOCK');
COMMIT;";                                                                 good 'clock: a source without a link'

    # --- 2 and 5 were taken while the clock was ten years ahead
    clock_snap 1 'c - 70'
    clock_snap 2 'SYSDATE + 3650'
    clock_snap 3 'c - 40'
    clock_snap 4 'SYSDATE - 100'
    clock_snap 5 'SYSDATE + 3650'
    in_repo "EXEC awrrepo.awr_purge.purge('CLOCK')";                      says 'clock: a date in the future does not keep the old snapshots' 'CLOCK: 3 snapshots before'
    clock_left;                                                           is 'clock: the later ones stay, the rows of the others are gone' '4,5/4,5'
    old_parts -14 0;                                                      is 'clock: so are the months before the cut' '0/0'
    in_repo '@repo/status.sql CLOCK QUICK'
    if [ "$RC" -eq 0 ] && ! printf '%s\n' "$OUT" | grep -q WARNING; then ok 'clock: status has no warning then'; else bad 'clock: status has no warning then'; fi

    # --- 6 was taken while the clock was more than a year behind
    clock_snap 6 'c - 40'
    clock_snap 7 'SYSDATE - 50'
    in_repo "EXEC awrrepo.awr_purge.purge('CLOCK')";                      says 'clock: an old date after good ones: the purge warns' 'CLOCK: WARNING: 1 snapshot(s) dated before the cut stay, the first is 6 of'
    clock_left;                                                           is 'clock: it takes no good snapshot along' '4,5,6,7/4,5,6,7'
    old_parts -14 0;                                                      is 'clock: its month stays' '1/1'
    in_repo '@repo/status.sql CLOCK QUICK';                               says 'clock: status shows the warning' 'WARNING    1 snapshot(s) dated before the cut stay'
    in_repo "DELETE FROM awrrepo.dba_hist_snapshot WHERE dbid = $K_DBID AND snap_id = 6;
COMMIT;
EXEC awrrepo.awr_purge.purge('CLOCK')";                                   says 'clock: a purge after the snapshot was removed by hand' 'CLOCK: 0 snapshots before'
    if ! printf '%s\n' "$OUT" | grep -q WARNING; then ok 'clock: it warns no more'; else bad 'clock: it warns no more'; fi
    old_parts -14 0;                                                      is 'clock: and has dropped the month' '0/0'

    clock_clear;                                                          good 'clock: source removed'
    in_repo "SELECT COUNT(*) FROM awrrepo.src_db WHERE alias = 'CLOCK';"; is 'clock: nothing is left' '0'
}

st_old() {
    local others before first purged before_cut
    in_repo 'SELECT keep_days FROM awrrepo.repo_setting;'; KEEP=$(printf '%s' "$OUT" | tr -d ' \n')
    [ "$KEEP" = 400 ] || { bad 'old: the test needs KEEP_DAYS = 400'; KEEP=''; return; }
    in_root 'SELECT dbid + 7 FROM v$database;'; O_DBID=$(printf '%s' "$OUT" | tr -d ' \n')
    # an interrupted run; the trigger would keep the texts of OLD
    drop_keep_trigger
    traces OLD
    [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 0/0/0/0 ] || in_repo '@repo/drop_source.sql OLD FORCE'
    in_root "SELECT COUNT(*) FROM dba_users WHERE username = '$O';"
    [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 0 ] || in_root "DROP USER $O CASCADE;"
    old_sweep -14 3
    old_parts -14 3
    [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 0/0 ] || { bad 'old: the repository has partitions of 12 to 27 months ago, which this test needs for itself'; KEEP=''; return; }
    in_repo "SELECT dbid || ' ' || last_snap_id || ' ' || TO_CHAR(last_end_time - 1/12, 'YYYYMMDDHH24MI') FROM awrrepo.src_db WHERE last_end_time IS NOT NULL ORDER BY alias;"; others=$OUT
    sums "$others"; before=$OUT;                                          good "old: $(printf '%s\n' "$others" | wc -l) other sources, their rows counted"

    ANS1=$SRC_ROOT_PW; in_root "@repo/source_user.sql $O";                good 'old: account for a source of 13 months ago'
    in_root "@repo/test/old_source.sql $O $((O_DBID - 7)) $O_DBID";       says 'old: its views' '24 views'

    # --- a first pull leaves out what the purge would remove
    old_add
    readers OLD
    in_repo "EXEC awrrepo.awr_pull.pull('OLD')";                          says 'old: a first pull starts at the cut date' 'OLD: 3 snapshots, last one 1006'
    sums "$O_DBID 9999 $(date +%Y%m%d%H%M)"; first=$OUT
    in_repo '@repo/verify.sql OLD';                                       good 'old: verify finds no difference'
    old_all_gone

    # --- the same source, pulled while the retention was longer
    keep 500
    old_add
    old_shows '1001, 1002, 1003'
    in_repo "EXEC awrrepo.awr_pull.pull('OLD')";                          says 'new month: a pull into months without a partition' 'OLD: 3 snapshots, last one 1003'
    in_repo '@repo/verify.sql OLD';                                       good 'new month: every row is there'
    old_parts -1 0;  before_cut=$(printf '%s' "$OUT" | tr -d ' \n')
    if [ "${before_cut%/*}" -ge 15 ]; then ok "new month: tables/partitions made for the first one: $before_cut"; else bad 'new month: partitions made for the first one'; fi
    old_shows '1001, 1002, 1003, 1004, 1006'
    in_repo '@repo/status.sql OLD QUICK';                                 says 'gap: status names one between two snapshots that were not pulled yet' 'purged 1 snapshot(s) before they were pulled: 1005 to 1005'
    in_repo "EXEC awrrepo.awr_pull.pull('OLD')";                          says 'gap: the pull names it too' 'WARNING: GAP: the source no longer has 1 snapshot(s)'
    in_repo '@repo/status.sql OLD QUICK';                                 says 'gap: afterwards it is a hole' 'HOLE       snapshots 1005 to 1005'
    in_repo "INSERT INTO awrrepo.dba_hist_sqltext (dbid, sql_id, sql_text, con_dbid) VALUES ($O_DBID, 'purgetest0001', 'x', 0);
COMMIT;";                                                                 good 'purge: a text that nothing names'
    in_repo 'UPDATE awrrepo.repo_setting SET keep_days = 5;';             stops 'purge: less than 31 days is refused' 'REPO_SETTING_KEEP_CK'
    keep "$KEEP"

    # --- killed while it drops partitions
    purge_until_lock dba_hist_tempstatxs
    kill_waiting AWR_PURGE;                                               says 'purge: killed between two partitions' 'killed 1'
    wait "$PURGE"
    let_go
    in_repo '@repo/status.sql OLD QUICK';                                 says 'purge: status says that it was cut off' 'CUT OFF: its session ended first'
    old_parts -1 0; OUT=$(printf '%s' "$OUT" | tr -d ' \n')
    if [ "${OUT#*/}" -gt 0 ] && [ "${OUT#*/}" -lt "${before_cut#*/}" ]; then ok "purge: part of the partitions is left ($OUT)"; else bad 'purge: part of the partitions is left'; fi
    in_repo "SELECT MIN(snap_id) || '/' || COUNT(*) FROM awrrepo.dba_hist_snapshot WHERE dbid = $O_DBID;"
    is 'purge: but no reader sees an old snapshot' '1003/3'

    # --- interrupted in its last step: only the texts are left.  Once it fails
    # there, once it is killed.  The second one gets there only because the first
    # did not end OK, and so does the purge after both.
    in_repo "CREATE TRIGGER system.awrrepo_test_keep BEFORE DELETE ON awrrepo.dba_hist_sqltext FOR EACH ROW WHEN (OLD.dbid = $O_DBID)
BEGIN RAISE_APPLICATION_ERROR(-20000, 'no text may go'); END;
/";                                                                       good 'texts: a trigger that keeps them'
    in_repo "EXEC awrrepo.awr_purge.purge('OLD')";                        stops 'texts: a purge fails when only they are left' 'no text may go'
    in_repo 'DROP TRIGGER system.awrrepo_test_keep;';                     good 'texts: trigger dropped again'
    old_parts -14 0;                                                      is 'purge: the next one has dropped the other partitions' '0/0'
    purge_until_lock dba_hist_sqltext
    kill_waiting 'AWR_PURGE OLD';                                         says 'texts: the next purge looks for them again, and is killed' 'killed 1'
    wait "$PURGE"
    let_go
    in_repo "SELECT COUNT(*) FROM awrrepo.dba_hist_sqltext WHERE dbid = $O_DBID AND sql_id = 'purgetest0001';"
    is 'texts: the unused one is still there' '1'

    hold 8 "SELECT alias FROM awrrepo.src_lock WHERE alias = 'OLD' FOR UPDATE;"
    in_repo "EXEC awrrepo.awr_pull.job_pull('OLD')";                      good 'busy: the job of a source that is being worked on just ends'
    in_repo 'EXEC awrrepo.awr_purge.daily';                               says 'purge: the daily one waits for the lock, then finishes, for every source' 'OLD: 0 snapshots before'
    let_go
    old_log;                                                              is 'purge: the log has all runs' 'KILLED,FAILED,KILLED,OK'
    sums "$O_DBID 9999 $(date +%Y%m%d%H%M)"; purged=$OUT
    if [ "$purged" = "$first" ]; then ok 'purge: what is left is what a first pull takes, reports and texts included'
    else OUT=$(diff <(printf '%s\n' "$first") <(printf '%s\n' "$purged")); bad 'purge: what is left is what a first pull takes, reports and texts included'; fi
    in_repo "EXEC awrrepo.awr_purge.purge('OLD')";                        says 'purge: a second run finds nothing to do' ' removed, 0 rows deleted'

    # --- a month rewritten
    in_repo "EXEC awrrepo.awr_purge.compact(TRUNC(SYSDATE - 400, 'MM'))"; says 'compact: one month' 'partitions rewritten'
    printf '%s\n' "$OUT" | sed 's/^/      /'
    old_parts 0 1; before_cut=$OUT
    old_parts 0 1 "AND partition_name LIKE 'M\\_%' ESCAPE '\\'";           is 'compact: its partitions have the name of the month' "$(printf '%s' "$before_cut" | tr -d ' \n')"
    old_parts 1 2 "AND partition_name LIKE 'M\\_%' ESCAPE '\\'";           is 'compact: those of the next month do not' '0/0'
    sums "$O_DBID 9999 $(date +%Y%m%d%H%M)"
    if [ "$OUT" = "$purged" ]; then ok 'compact: every row is still there'; else bad 'compact: every row is still there'; fi
    in_repo "SELECT COUNT(*) FROM dba_ind_partitions WHERE index_owner = 'AWRREPO' AND status <> 'USABLE';"; is 'compact: every index partition is usable' '0'
    old_all_gone

    sums "$others"
    if [ "$OUT" = "$before" ]; then ok 'purge: the other sources have all their rows'; else OUT=$(diff <(printf '%s\n' "$before") <(printf '%s\n' "$OUT")); bad 'purge: the other sources have all their rows'; fi
    in_root "DROP USER $O CASCADE;";                                      good 'old: account dropped again'
    in_repo 'SELECT keep_days FROM awrrepo.repo_setting;';                is 'old: the retention is as before' 400
    KEEP=''
}

# The scheduler jobs, with real snapshots of the PDB.  Takes 6 minutes: a
# snapshot is pulled 5 minutes after its end.
st_jobs() {
    local last i
    dbid_of_pdb
    in_repo "SELECT LISTAGG(job_name || ' ' || enabled, ', ') WITHIN GROUP (ORDER BY job_name) FROM dba_scheduler_jobs WHERE owner = 'AWRREPO';"
    says 'jobs: one per source and the purge' 'AWR_PULL_CDB1 TRUE, AWR_PULL_PDB1 TRUE, AWR_PURGE_JOB TRUE'
    in_repo "WITH x AS (SELECT snap_id, CAST(end_interval_time AS DATE) AS e FROM awrrepo.dba_hist_snapshot WHERE dbid = (SELECT dbid FROM awrrepo.src_db WHERE alias = 'CDB1')),
 g AS (SELECT ROUND(MEDIAN(d) * 1440) AS step FROM (SELECT e - LAG(e) OVER (ORDER BY snap_id) AS d FROM x) WHERE d IS NOT NULL),
 n AS (SELECT CAST(awrrepo.awr_admin.next_run('CDB1') AS DATE) AS t FROM dual)
 SELECT CASE WHEN t > SYSDATE AND t < SYSDATE + 2 * step / 1440 AND MOD(ROUND((t - (SELECT MAX(e) FROM x)) * 1440) - 6, step) = 0 THEN 'fits' ELSE 'step ' || step || ' next ' || TO_CHAR(t, 'HH24:MI:SS') END FROM g, n;"
    is 'jobs: the next run is 6 minutes after an expected snapshot' 'fits'

    in_repo "SELECT last_snap_id FROM awrrepo.src_db WHERE alias = 'PDB1';"; last=$(printf '%s' "$OUT" | tr -d ' \n')
    job_off PDB1
    in_repo "EXEC DBMS_WORKLOAD_REPOSITORY.CREATE_SNAPSHOT
EXEC DBMS_SESSION.SLEEP(15)
EXEC DBMS_WORKLOAD_REPOSITORY.CREATE_SNAPSHOT";                           good 'jobs: two new snapshots of the PDB'
    in_repo '@repo/status.sql PDB1 QUICK';                                says 'status: shows the lag' 'lag        2 snapshots, '
    printf '%s\n' "$OUT" | grep '^lag' | sed 's/^/      /'
    run_job PDB1;                                                         is 'jobs: a snapshot that has just ended is not pulled yet' 'OK//'
    in_repo "SELECT last_snap_id FROM awrrepo.src_db WHERE alias = 'PDB1';"; is 'jobs: so nothing new is there' "$last"
    echo '      waiting for the two snapshots to settle'
    for i in $(seq 40); do
        in_repo '@repo/status.sql PDB1 QUICK'
        ! printf '%s\n' "$OUT" | grep -q '2 of them ready' || break
        sleep 10
    done
    in_repo "EXEC awrrepo.awr_admin.set_enabled('PDB1', 'N')
EXEC DBMS_SCHEDULER.RUN_JOB('AWRREPO.AWR_PULL_PDB1', TRUE)";              good 'disabled: the job runs'
    in_repo "SELECT last_snap_id FROM awrrepo.src_db WHERE alias = 'PDB1';"; is 'disabled: and does nothing' "$last"
    in_repo "EXEC awrrepo.awr_pull.pull('PDB1')";                         stops 'disabled: a pull by hand says so' 'source PDB1 is disabled'
    in_repo '@repo/status.sql PDB1 QUICK';                                says 'disabled: status says so' 'DISABLED: it is not pulled'
    in_repo "EXEC awrrepo.awr_admin.set_enabled('PDB1', 'Y')";            good 'disabled: enabled again'
    in_repo "EXEC awrrepo.awr_admin.set_enabled('PDB1', 'maybe')";        stops 'disabled: only Y and N' 'enabled is Y or N'

    in_repo 'ALTER USER awrrepo_src ACCOUNT LOCK;'
    run_job PDB1
    if printf '%s\n' "$OUT" | grep -q '^FAILED/.*ORA-28000.*/.*ORA-28000'; then ok 'error: a source that refuses the link is in the log and the registry'; else bad 'error: a source that refuses the link is in the log and the registry'; fi
    in_repo '@repo/status.sql PDB1';                                      says 'error: status shows it' 'LAST ERROR '
    if printf '%s\n' "$OUT" | grep -q 'NOT CHECKED, the source does not answer.*ORA-28000' && printf '%s\n' "$OUT" | grep -q '^total'; then ok 'error: and all it knows without the source'; else bad 'error: and all it knows without the source'; fi
    in_repo 'ALTER USER awrrepo_src ACCOUNT UNLOCK;';                     good 'error: the source is back'
    run_job PDB1                                                          # GAP: somebody has dropped a snapshot of the PDB
    if printf '%s\n' "$OUT" | grep -q '^OK//$\|^GAP/.*/$'; then ok 'error: the next run of the job works and clears it'; else bad 'error: the next run of the job works and clears it'; fi
    in_repo "SELECT COUNT(*) FROM awrrepo.dba_hist_snapshot WHERE dbid = $PDB_DBID AND snap_id > $last;"; is 'jobs: the two snapshots are there' '2'
    in_repo '@repo/verify.sql PDB1';                                      good 'jobs: no row is missing'
    no_doubles "$PDB_DBID" PDB1
    job_on PDB1;                                                          good 'jobs: the job of PDB1 is on again'

    in_repo "EXEC DBMS_SCHEDULER.RUN_JOB('AWRREPO.AWR_PURGE_JOB', TRUE)"; good 'purge job: runs'
    in_repo "SELECT COUNT(*) || '/' || SUM(snapshots) || '/' || MAX(status) FROM (SELECT p.*, ROW_NUMBER() OVER (PARTITION BY alias ORDER BY purge_id DESC) AS rn FROM awrrepo.purge_log p WHERE alias IN ('CDB1', 'PDB1')) WHERE rn = 1;"
    is 'purge job: both sources, nothing is old enough' '2/0/OK'
}

st_small() {
    local before
    dbid_of_pdb
    in_repo "SELECT COUNT(*) FROM awrrepo.src_db WHERE alias = 'PDB1';"
    if [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 1 ]; then
        in_repo '@repo/drop_source.sql PDB1 CDB1';                        stops 'drop: the second alias differs' 'not confirmed'
        printf 'CONNECT AWR_PDB1/%s@%s\nEXEC DBMS_SESSION.SLEEP(8)\nEXIT\n' "$RDR_PDB_PW" "$T_PDB_SVC" > "$TMP/r.sql"
        sqlplus -S /nolog "@$TMP/r.sql" > /dev/null 2>&1 & lock_pid=$!
        sleep 3
        in_repo '@repo/drop_source.sql PDB1 PDB1';                        stops 'drop: refused while a reader is connected' 'are connected'
        wait "$lock_pid"
        in_repo '@repo/drop_source.sql PDB1 PDB1';                        says 'drop: PDB source removed' 'source PDB1 removed'
        traces PDB1; is 'drop: no account, registry row, link or job is left' '0/0/0/0'
        in_repo "DECLARE n NUMBER; t NUMBER := 0; BEGIN FOR x IN (SELECT table_name FROM awrrepo.repo_tables) LOOP
 EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM awrrepo.' || x.table_name || ' WHERE dbid = $PDB_DBID' INTO n; t := t + n; END LOOP; DBMS_OUTPUT.PUT_LINE(t); END;
/"
        is 'drop: no row is left' '0'
    fi
    PRE='ALTER SESSION SET GLOBAL_NAMES = TRUE;' add PDB1 "$T_PDB_SVC" AWRREPO_SRC "$SRC_PDB_PW" "$PDB_DBID"
    says 'add with GLOBAL_NAMES = TRUE: link named after the source' '@AWR_SRC_PDB1'
    in_repo '@repo/drop_source.sql PDB1 FORCE';                           says 'drop with FORCE' 'source PDB1 removed'
    add PDB1 "$T_PDB_SVC" AWRREPO_SRC "$SRC_PDB_PW" "$PDB_DBID";          says 'PDB source: added' 'source PDB1 added'
    job_off PDB1
    readers PDB1

    in_repo "EXEC awrrepo.awr_pull.pull('PDB1', 1)";                      says 'PDB source: first day pulled' 'PDB1: '
    small_state; before=$OUT
    # The next batch meets a row that is already there, in the 12th of 20 tables.
    in_repo "DECLARE v_id NUMBER; v_day DATE; BEGIN
 SELECT MIN(snap_id), MIN(TRUNC(CAST(end_interval_time AS DATE))) KEEP (DENSE_RANK FIRST ORDER BY snap_id) INTO v_id, v_day FROM sys.dba_hist_snapshot
 WHERE dbid = $PDB_DBID AND snap_id > (SELECT last_snap_id FROM awrrepo.src_db WHERE alias = 'PDB1');
 INSERT INTO awrrepo.dba_hist_tempstatxs (snap_id, dbid, instance_number, file#, creation_change#, filename, ts#, con_dbid, con_id, repo_date)
 SELECT snap_id, dbid, instance_number, file#, creation_change#, filename, ts#, con_dbid, 99, v_day FROM sys.dba_hist_tempstatxs WHERE dbid = $PDB_DBID AND snap_id = v_id AND ROWNUM = 1;
 IF SQL%ROWCOUNT = 0 THEN RAISE_APPLICATION_ERROR(-20000, 'no row planted'); END IF; COMMIT; END;
/"
    good 'restart: a row in the way of the next batch'
    in_repo "EXEC awrrepo.awr_pull.pull('PDB1')";                         stops 'restart: the pull fails in the middle of the batch' 'ORA-00001'
    small_state; RC=0; if [ "$OUT" = "$before" ]; then ok "restart: nothing of the batch is visible ($(printf '%s' "$OUT" | tr -d ' \n'))"; else bad "restart: nothing of the batch is visible (wanted $before)"; fi
    in_repo "SELECT CASE WHEN last_error LIKE '%ORA-00001%' THEN 'Y' END || (SELECT MAX(status) KEEP (DENSE_RANK LAST ORDER BY pull_id) FROM awrrepo.pull_log WHERE alias = 'PDB1') FROM awrrepo.src_db WHERE alias = 'PDB1';"
    is 'restart: registry and log have the error' 'YFAILED'
    in_repo "DELETE FROM awrrepo.dba_hist_tempstatxs WHERE con_id = 99 AND dbid = $PDB_DBID;
COMMIT;"
    # one stored name lost, one name the source does not have any more
    in_repo "DECLARE v_n NUMBER; BEGIN
 UPDATE awrrepo.dba_hist_seg_stat_obj SET object_name = '** MISSING: test' WHERE dbid = $PDB_DBID AND object_name NOT LIKE '** %' AND ROWNUM = 1;
 UPDATE awrrepo.dba_hist_seg_stat_obj SET object_name = 'KEPT_NAME' WHERE dbid = $PDB_DBID AND object_name LIKE '** MISSING%' AND object_name <> '** MISSING: test' AND ROWNUM = 1;
 v_n := SQL%ROWCOUNT;
 UPDATE awrrepo.dba_hist_seg_stat_obj SET object_name = 'KEPT_NAME' WHERE dbid = $PDB_DBID AND object_name LIKE '** TRANSIENT%' AND ROWNUM = 1;
 DBMS_OUTPUT.PUT_LINE('kept=' || (v_n + SQL%ROWCOUNT) || ' transient=' || SQL%ROWCOUNT); COMMIT; END;
/"
    KEPT=$(printf '%s\n' "$OUT" | sed -n 's/^kept=\([0-9]*\) .*/\1/p')
    printf '%s\n' "$OUT" | sed -n 's/^kept=/      placeholder names to keep: /p'
    in_repo "EXEC awrrepo.awr_pull.pull('PDB1')";                         says 'restart: the next pull goes on' 'PDB1: '
    printf '%s\n' "$OUT" | tail -1 | sed 's/^/      /'
    in_repo "SELECT NVL(last_error, 'none') FROM awrrepo.src_db WHERE alias = 'PDB1';"; is 'restart: the error is cleared' 'none'
    in_repo "SELECT COUNT(*) FROM awrrepo.dba_hist_seg_stat_obj WHERE dbid = $PDB_DBID AND object_name = '** MISSING: test';"; is 'segment names: a real name replaces ** MISSING' '0'
    in_repo "SELECT COUNT(*) FROM awrrepo.dba_hist_seg_stat_obj WHERE dbid = $PDB_DBID AND object_name = 'KEPT_NAME';"
    if [ "${KEPT:-0}" -gt 0 ]; then is 'segment names: ** MISSING and ** TRANSIENT do not replace a real name' "$KEPT"; else echo 'skip  segment names: this source has no placeholder name'; fi
    in_repo "SELECT COUNT(*) FROM awrrepo.dba_hist_snapshot;"; before=$OUT
    in_repo "EXEC awrrepo.awr_pull.pull('PDB1', 0)";                      good 'pull: a run without new snapshots'
    in_repo "SELECT COUNT(*) FROM awrrepo.dba_hist_snapshot;"; if [ "$OUT" = "$before" ]; then ok 'pull: it adds nothing'; else bad 'pull: it adds nothing'; fi
    in_repo "DECLARE n NUMBER; t NUMBER := 0; BEGIN FOR x IN (SELECT table_name FROM awrrepo.repo_tables UNION ALL SELECT 'SRC_USERS' FROM dual UNION ALL SELECT 'SRC_INSTANCE' FROM dual) LOOP
 EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM awrrepo.' || x.table_name || ' WHERE dbid NOT IN (SELECT dbid FROM awrrepo.src_db)' INTO n; t := t + n; END LOOP; DBMS_OUTPUT.PUT_LINE(t); END;
/"
    is 'no row in any table without a registered source' '0'
    job_on PDB1;                                                          good 'PDB source: its job is on'
}

st_verify() {
    for a in CDB1 PDB1; do
        in_repo "@repo/verify.sql $a"
        if [ "$RC" -eq 0 ] && [ "$(printf '%s\n' "$OUT" | grep -c '^equal ')" = 19 ] && ! printf '%s\n' "$OUT" | grep -q 'DIFFERS\|MISSING'; then ok "verify $a: 19 tables with the source's row counts"; else bad "verify $a"; fi
    done
    in_repo '@repo/status.sql';      says 'status: both sources' '=== PDB1'
    printf '%s\n' "$OUT" | grep '^===\|^snapshots\|^total\|WARNING' | sed 's/^/      /'
    if printf '%s\n' "$OUT" | grep -q WARNING; then bad 'status: no warning'; else ok 'status: no warning'; fi
    # the numbers of status against the views of SYS, without the link
    local a id lo hi there
    for a in CDB1 PDB1; do
        in_repo "@repo/status.sql $a"; printf '%s\n' "$OUT" | awk '$4 == "equal" { print $1, $2, $5, $6 }' > "$TMP/status.txt"
        in_repo "SELECT dbid || ' ' || first_snap_id || ' ' || last_snap_id FROM awrrepo.src_db WHERE alias = '$a';"; read -r id lo hi <<< "$OUT"
        there=in_root; [ "$a" = CDB1 ] || there=in_repo
        $there "DECLARE n NUMBER; v NUMBER; BEGIN SELECT GREATEST(MIN(snap_id), $lo) INTO v FROM sys.dba_hist_snapshot WHERE dbid = $id;
$(while read -r t _; do echo " SELECT COUNT(*) INTO n FROM sys.$t WHERE dbid = $id AND snap_id BETWEEN v AND $hi; DBMS_OUTPUT.PUT_LINE('$t ' || n);"; done < "$TMP/status.txt")
END;
/"
        printf '%s\n' "$OUT" | sort > "$TMP/there.txt"
        cut -d' ' -f1,4 "$TMP/status.txt" | sort > "$TMP/said.txt"
        OUT=$(diff "$TMP/said.txt" "$TMP/there.txt")
        if [ -z "$OUT" ] && [ "$(wc -l < "$TMP/said.txt")" = 19 ]; then ok "status $a: 19 tables, the source's rows as counted on the source"; else bad "status $a: the source's rows as counted on the source"; fi
        no_doubles "$id" "$a"
    done
    in_repo '@repo/status.sql NO_SUCH';  stops 'status: unknown alias' 'there is no source NO_SUCH'
}

st_sqltext() {
    # as if a stored SQL_ID had come up in another container after the last pull
    in_repo "BEGIN DELETE FROM awrrepo.dba_hist_sqltext t WHERE ROWNUM = 1 AND EXISTS (SELECT 1 FROM awrrepo.dba_hist_sqlstat q WHERE q.dbid = t.dbid AND q.sql_id = t.sql_id)
 AND NOT EXISTS (SELECT 1 FROM awrrepo.dba_hist_sqlstat q WHERE q.dbid = t.dbid AND q.sql_id = t.sql_id AND q.con_dbid = t.con_dbid)
 AND NOT EXISTS (SELECT 1 FROM awrrepo.dba_hist_active_sess_history q WHERE q.dbid = t.dbid AND t.sql_id IN (q.sql_id, q.top_level_sql_id) AND q.con_dbid = t.con_dbid)
 AND dbid = (SELECT dbid FROM awrrepo.src_db WHERE alias = 'CDB1');
DBMS_OUTPUT.PUT_LINE('n=' || SQL%ROWCOUNT); COMMIT; END;
/"
    if printf '%s\n' "$OUT" | grep -q 'n=1'; then
        in_repo '@repo/verify.sql CDB1';                                  good 'sqltext: a SQL text only another container needs is not missing'
    else echo 'skip  sqltext: every SQL text belongs to a pulled statement of its container'; fi
}

st_isolation() {
    local a pw
    for a in CDB1 PDB1; do
        case $a in CDB1) pw=$RDR_ROOT_PW;; PDB1) pw=$RDR_PDB_PW;; esac
        in_repo "SELECT TO_CHAR(dbid) FROM awrrepo.src_db WHERE alias = '$a';"; id=$(printf '%s' "$OUT" | tr -d ' \n')
        # rows of another DBID through any view, and own rows against the tables
        printf 'SET FEEDBACK OFF SERVEROUTPUT ON PAGESIZE 0 LINESIZE 200\nWHENEVER SQLERROR EXIT FAILURE\nCONNECT AWR_%s/%s@%s\n%s\nEXIT\n' "$a" "$pw" "$T_PDB_SVC" "DECLARE n NUMBER; o NUMBER; t NUMBER; v PLS_INTEGER := 0; x NUMBER := 0; d NUMBER := 0; s VARCHAR2(20); BEGIN
 FOR w IN (SELECT view_name FROM user_views WHERE view_name LIKE 'DBA%') LOOP
  EXECUTE IMMEDIATE 'SELECT COUNT(*), COUNT(CASE WHEN dbid <> $id THEN 1 END) FROM ' || w.view_name INTO n, o;
  EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM awrrepo.' || w.view_name || ' WHERE dbid = $id' INTO t;
  v := v + 1; x := x + o; d := d + ABS(n - t);
 END LOOP;
 SELECT COUNT(*) INTO n FROM (SELECT 1 FROM dba_hist_seg_stat_obj GROUP BY dbid, ts#, obj#, dataobj# HAVING COUNT(*) > 1);
 SELECT COUNT(*) INTO o FROM v\$database d, v\$instance i;
 SELECT COUNT(CASE WHEN source_alias = '$a' AND last_pull IS NOT NULL AND last_snap_end IS NOT NULL THEN 1 END) || ' of ' || COUNT(*) INTO s FROM awrrepo_source;
 DBMS_OUTPUT.PUT_LINE('views ' || v || ', foreign rows ' || x || ', lost rows ' || d || ', double names ' || n || ', v\$ rows ' || o || ', own source rows ' || s); END;
/
SELECT 'privileges ' || LISTAGG(privilege, ',') WITHIN GROUP (ORDER BY 1) FROM session_privs;" > "$TMP/r.sql"
        OUT=$(sqlplus -S /nolog "@$TMP/r.sql" 2>&1 | sed '/^ *$/d'); RC=0
        says "reader AWR_$a: own rows only, one name per segment" 'views 24, foreign rows 0, lost rows 0, double names 0, v$ rows 1, own source rows 1 of 1'
        says "reader AWR_$a: CREATE SESSION only" 'privileges CREATE SESSION'
    done
}

# pair <tag> <A connect> <B connect> <compare options> -- <report arguments>
pair() {
    local tag=$1 a=$2 b=$3 opts=$4; shift 5
    A=$a B=$b OUT=$T_OUT repo/test/run_pair.sh "$tag" "$@" | sed 's/^/      /'
    [ "${PIPESTATUS[0]}" -eq 0 ] || { OUT=''; bad "report $tag: both runs"; return; }
    OUT=$(eval "python3 repo/test/compare.py '$T_OUT/$tag.a.html' '$T_OUT/$tag.b.html' --show 2 $opts"); RC=$?
    printf '%s\n' "$OUT" | grep -v ' same ' | cut -c1-230 | sed 's/^/      /'
    good "report $tag: $(printf '%s\n' "$OUT" | grep -c ' same ') sections the same, $(printf '%s\n' "$OUT" | grep -c ' TIES ') ties, $(printf '%s\n' "$OUT" | grep -c ' diff ') expected differences"
    if [ "$(grep -c 'needs SELECT on' "$T_OUT/$tag.b.html")" -le "$(grep -c 'needs SELECT on' "$T_OUT/$tag.a.html")" ]; then ok "report $tag: no grant note the source lacks"; else bad "report $tag: no grant note the source lacks"; fi
}

# Two comparisons per window.  "cut": the source limited to the snapshots the
# repository holds must give the same report in every section.  "raw": the
# source as it was at the last pull, with all its older history; only the
# sections that read the whole history, or segment names, may differ.
# Both leave out what the source has recorded after the last pull.  The report
# looks past the end of its window: the undo row that crosses the end is stored
# with the next snapshot, and the newest snapshot of a statement decides whether
# it counts as a system one.
st_report() {
    local lo hi t0 t1 cut rdr end
    in_repo "EXEC awrrepo.awr_pull.pull('CDB1')";                          says 'report: pulled to date' 'CDB1: '
    in_repo "SELECT first_snap_id || ' ' || last_snap_id || ' ' || (SELECT TO_CHAR(MIN(end_interval_time), 'YYYYMMDDHH24MISS') FROM awrrepo.dba_hist_snapshot x WHERE x.dbid = d.dbid)
 || ' ' || TO_CHAR(last_end_time, 'YYYYMMDDHH24MISS') FROM awrrepo.src_db d WHERE alias = 'CDB1';"
    read -r lo hi t0 t1 <<< "$OUT"
    ANS1=$SRC_ROOT_PW; in_root '@repo/source_user.sql C##AWRREPO_CUT';     good 'report: account for the cut source'
    in_root "@repo/test/cut_source.sql C##AWRREPO_CUT $lo $hi $t0 $t1 SAFE";  says 'report: cut to what the repository holds' 'cut views'
    cut="C##AWRREPO_CUT/$SRC_ROOT_PW@$T_ROOT_SVC"
    rdr="AWR_CDB1/$RDR_ROOT_PW@$T_PDB_SVC"
    in_root "DECLARE t VARCHAR2(128); BEGIN SELECT default_tablespace INTO t FROM dba_users WHERE username = 'C##AWRREPO_CUT';
 EXECUTE IMMEDIATE 'ALTER USER C##AWRREPO_CUT QUOTA 10M ON ' || t; END;
/
GRANT CREATE TABLE, CREATE VIEW, CREATE DATABASE LINK TO C##AWRREPO_CUT;"
    CONN=$cut in_root "@repo/test/cut_names.sql AWR_CDB1 $RDR_ROOT_PW $T_PDB_SVC";  says 'report: segment names the source has lost' 'segment names: '
    printf '%s\n' "$OUT" | grep '^segment names' | sed 's/^/      /'
    in_repo "SELECT TO_CHAR(TRUNC(last_end_time, 'HH24'), 'YYYY-MM-DD HH24:MI') FROM awrrepo.src_db WHERE alias = 'CDB1';"; end=$OUT
    local nm="--name 'CDB1 / $T_PDB=CDB1'" exp='--expect 06_top_sql,14_segment_io'
    SQLMON=N pair root_hourly_cut  "$cut"  "$rdr" "$nm"      -- "$end" 1 6 10 0 1 h
    [ "${T_ONE:-}" != yes ] || { in_root 'DROP USER C##AWRREPO_CUT CASCADE;';  good 'report: cut source dropped again'; return; }
    SQLMON=Y pair root_sqlmon_cut  "$cut"  "$rdr" "$nm"      -- "$end" 1 6 10 0 1 h
    SQLMON=Y pair root_daily_cut   "$cut"  "$rdr" "$nm"      -- "$end" 1 5 10 0 1 d
    SQLMON=N pair root_profile_cut "$cut"  "$rdr" "$nm"      -- "$end" 1 6 10 0 1 h comprehensive N '' 7
    in_root "@repo/test/cut_source.sql C##AWRREPO_CUT 0 $hi 19000102000000 $t1 RAW";  says 'report: now with all older history' '(RAW), snapshots 0 to'
    SQLMON=Y pair root_sqlmon_raw  "$cut"  "$rdr" "$nm $exp" -- "$end" 1 6 10 0 1 h
    SQLMON=Y pair root_daily_raw   "$cut"  "$rdr" "$nm $exp" -- "$end" 1 5 10 0 1 d
    in_root 'DROP USER C##AWRREPO_CUT CASCADE;';                           good 'report: cut source dropped again'
}

# The PDB: its whole own history is in the repository, so nothing is cut.  Once it
# has purged a snapshot the repository keeps, section 06 rightly differs.
st_report_pdb() {
    if [ -z "${T_PDB_ARGS:-}" ]; then
        echo 'skip  report_pdb: set T_PDB_ARGS'
        return
    fi
    dbid_of_pdb
    local src="AWRREPO_SRC/$SRC_PDB_PW@$T_PDB_SVC" rdr="AWR_PDB1/$RDR_PDB_PW@$T_PDB_SVC"
    eval "set -- $T_PDB_ARGS"
    local exp=''
    in_repo "SELECT COUNT(*) FROM awrrepo.dba_hist_snapshot x WHERE dbid = $PDB_DBID AND NOT EXISTS (SELECT 1 FROM sys.dba_hist_snapshot y WHERE y.dbid = x.dbid AND y.snap_id = x.snap_id);"
    [ "$(printf '%s' "$OUT" | tr -d ' \n')" = 0 ] || exp='--expect 06_top_sql'
    SQLMON=N A_DBIDS=$PDB_DBID pair pdb        "$src" "$rdr" "$exp" -- "$@"
    [ "${T_ONE:-}" != yes ] || return
    SQLMON=Y A_DBIDS=$PDB_DBID pair pdb_sqlmon "$src" "$rdr" "$exp" -- "$@"
    if grep -q 'Captured executions per statement' "$T_OUT/pdb_sqlmon.a.html" && [ "$(sqlmon_points a)" -gt 0 ]; then
        if [ "$(sqlmon_points a)" = "$(sqlmon_points b)" ]; then ok "report pdb_sqlmon: $(sqlmon_points b) SQL Monitor executions on both sides"
        else OUT=''; bad "report pdb_sqlmon: SQL Monitor executions $(sqlmon_points a) on the source, $(sqlmon_points b) in the reader"; fi
    else
        echo 'skip  report pdb_sqlmon: the source has no SQL Monitor data in that span'
    fi
}
sqlmon_points() { sed -n '/AWR-SECTION: 18_sqlmon BEGIN/,/AWR-SECTION: 18_sqlmon END/p' "$T_OUT/pdb_sqlmon.$1.html" | tr -d '\n' | grep -o '{"t":"' | wc -l; }

stages=("$@")
[ $# -gt 0 ] || stages=(install users negative big small gone clock old jobs verify sqltext isolation)
for s in "${stages[@]}"; do
    case $s in
        fresh|install|users|negative|big|small|gone|clock|old|jobs|verify|sqltext|isolation|report|report_pdb) echo "== $s"; "st_$s" ;;
        *) sed -n '3,59p' "$0"; exit 2 ;;
    esac
done
echo
if [ "$fail" -eq 0 ]; then echo "repo tests: all $n checks passed"; else echo "repo tests: $fail of $n checks FAILED"; exit 1; fi
