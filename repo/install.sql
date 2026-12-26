-- repo/install.sql -- creates the AWR repository in this database.
--   sqlplus <dba>@<repository PDB> @repo/install.sql <tablespace> [quota]
-- from the project root (the files it includes are found from there).
--
-- Run as a DBA in the container that will hold the repository (a PDB, or a
-- non-CDB; not a CDB root).  <tablespace> must exist; quota is a size such as
-- 50G (default UNLIMITED).  Needs Oracle 19c Enterprise Edition with
-- Partitioning.
--
-- Creates
--   * the account AWRREPO, without a password: nobody logs in as AWRREPO
--   * the registry SRC_DB, SRC_LOCK, SRC_INSTANCE, SRC_USERS, the list REPO_TABLES,
--     the retention REPO_SETTING, the logs PULL_LOG, PULL_LOG_TABLE, PURGE_LOG
--   * one table per AWR view the report reads, with staging tables
--     (repo/ddl/tables.sql, generated)
--   * the packages AWR_ADMIN, AWR_PULL and AWR_PURGE
--   * the scheduler job AWR_PURGE_JOB (daily, 02:50), and AWR_PULL_<ALIAS> for a
--     source that was registered before there were jobs
-- It reads no AWR data and touches no source.  Repeatable: what exists stays,
-- the packages are replaced.  A pull that runs is waited for; if that takes
-- too long (ORA-04021), run it again later.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED LINESIZE 200 DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
WHENEVER OSERROR EXIT FAILURE ROLLBACK
SET TERMOUT OFF
COLUMN c1 NEW_VALUE 1 NOPRINT
COLUMN c2 NEW_VALUE 2 NOPRINT
SELECT '' AS c1, '' AS c2 FROM dual WHERE 1 = 0;
SET TERMOUT ON

DECLARE
    v_ts    VARCHAR2(128) := UPPER(TRIM('&1'));
    v_quota VARCHAR2(30)  := UPPER(NVL(TRIM('&2'), 'UNLIMITED'));
    v_n     PLS_INTEGER;
    PROCEDURE stop(p_msg VARCHAR2) IS
    BEGIN
        RAISE_APPLICATION_ERROR(-20100, p_msg);
    END stop;
    PROCEDURE mk(p_name VARCHAR2, p_sql VARCHAR2) IS
        v_there PLS_INTEGER;
    BEGIN
        SELECT COUNT(*) INTO v_there FROM dba_objects WHERE owner = 'AWRREPO' AND object_name = p_name;
        IF v_there = 0 THEN
            EXECUTE IMMEDIATE p_sql;
        END IF;
    END mk;
BEGIN
    IF v_ts IS NULL THEN
        stop('usage: @repo/install.sql <tablespace> [quota]');
    END IF;
    IF NOT REGEXP_LIKE(v_quota, '^(UNLIMITED|[0-9]+[KMGT]?)$') THEN
        stop('quota must be UNLIMITED or a size such as 50G, not ' || v_quota);
    END IF;
    IF SYS_CONTEXT('USERENV', 'CON_NAME') = 'CDB$ROOT' THEN
        stop('this is the root of a container database: connect to the PDB that will hold the repository');
    END IF;
    IF DBMS_DB_VERSION.VERSION < 19 THEN
        stop('the repository needs Oracle 19c, this is ' || DBMS_DB_VERSION.VERSION);
    END IF;
    SELECT COUNT(*) INTO v_n FROM v$option WHERE parameter = 'Partitioning' AND value = 'TRUE';
    IF v_n = 0 THEN
        stop('the repository needs Enterprise Edition with the Partitioning option');
    END IF;
    SELECT COUNT(*) INTO v_n FROM dba_tablespaces WHERE tablespace_name = v_ts AND contents = 'PERMANENT';
    IF v_n = 0 THEN
        stop('tablespace ' || v_ts || ' does not exist here');
    END IF;

    SELECT COUNT(*) INTO v_n FROM dba_users WHERE username = 'AWRREPO';
    IF v_n = 0 THEN
        EXECUTE IMMEDIATE 'CREATE USER awrrepo NO AUTHENTICATION DEFAULT TABLESPACE "' || v_ts || '" QUOTA ' || v_quota || ' ON "' || v_ts || '"';
    END IF;
    -- the only system privileges: the packages create the links and the jobs
    EXECUTE IMMEDIATE 'GRANT CREATE DATABASE LINK, CREATE JOB TO awrrepo';

    -- one row: how long history is kept, for every source
    mk('REPO_SETTING', q'[CREATE TABLE awrrepo.repo_setting (
        one       NUMBER DEFAULT 1   NOT NULL CONSTRAINT repo_setting_pk PRIMARY KEY CONSTRAINT repo_setting_one_ck CHECK (one = 1),
        keep_days NUMBER DEFAULT 400 NOT NULL CONSTRAINT repo_setting_keep_ck CHECK (keep_days >= 31))]');
    EXECUTE IMMEDIATE 'INSERT INTO awrrepo.repo_setting (one) SELECT 1 FROM dual WHERE NOT EXISTS (SELECT 1 FROM awrrepo.repo_setting)';
    COMMIT;

    -- one row per source database
    mk('SRC_DB', q'[CREATE TABLE awrrepo.src_db (
        alias          VARCHAR2(20)  NOT NULL CONSTRAINT src_db_pk PRIMARY KEY,
        dbid           NUMBER        NOT NULL CONSTRAINT src_db_dbid_uk UNIQUE,
        src_dbid       NUMBER        NOT NULL,
        src_con_dbid   NUMBER        NOT NULL,
        src_con_id     NUMBER        NOT NULL,
        src_con_name   VARCHAR2(128) NOT NULL,
        db_name        VARCHAR2(30)  NOT NULL,
        db_link        VARCHAR2(261) NOT NULL,
        reader         VARCHAR2(128) NOT NULL,
        enabled        VARCHAR2(1)   DEFAULT 'Y' NOT NULL CONSTRAINT src_db_enabled_ck CHECK (enabled IN ('Y', 'N')),
        backfill_from  DATE,
        first_snap_id  NUMBER,
        last_snap_id   NUMBER,
        last_end_time  DATE,
        last_pull      DATE,
        last_error     VARCHAR2(4000),
        added          DATE          DEFAULT SYSDATE NOT NULL)]');
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN awrrepo.src_db.dbid IS 'The history that is pulled: DBID of every AWR row of this source']';
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN awrrepo.src_db.src_dbid IS 'V$DATABASE.DBID of the source; a PDB files its persisted reports under it']';
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN awrrepo.src_db.src_con_id IS 'CON_ID of the container the link lands in']';
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN awrrepo.src_db.last_snap_id IS 'Lower bound of the next pull: every snapshot up to here is complete']';
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN awrrepo.src_db.last_error IS 'Message of the last failed pull, empty after a good one']';

    -- A pull or a removal of a source holds its row here for as long as it runs.
    -- (DBMS_LOCK would need a grant that only SYS can give.)
    mk('SRC_LOCK', q'[CREATE TABLE awrrepo.src_lock (
        alias VARCHAR2(20) NOT NULL CONSTRAINT src_lock_pk PRIMARY KEY)]');
    -- sources registered before this table existed
    EXECUTE IMMEDIATE 'INSERT INTO awrrepo.src_lock (alias) SELECT alias FROM awrrepo.src_db MINUS SELECT alias FROM awrrepo.src_lock';
    COMMIT;

    -- what V$INSTANCE and ALL_USERS return to a reader
    mk('SRC_INSTANCE', q'[CREATE TABLE awrrepo.src_instance (
        dbid            NUMBER       NOT NULL,
        instance_number NUMBER       NOT NULL,
        instance_name   VARCHAR2(64) NOT NULL,
        host_name       VARCHAR2(256),
        version         VARCHAR2(17),
        CONSTRAINT src_instance_pk PRIMARY KEY (dbid, instance_number))]');
    mk('SRC_USERS', q'[CREATE TABLE awrrepo.src_users (
        dbid     NUMBER        NOT NULL,
        user_id  NUMBER        NOT NULL,
        username VARCHAR2(128) NOT NULL,
        created  DATE          NOT NULL,
        CONSTRAINT src_users_pk PRIMARY KEY (dbid, user_id))]');

    -- the tables of repo/ddl/tables.sql, and how the pull treats them
    mk('REPO_TABLES', q'[CREATE TABLE awrrepo.repo_tables (
        table_name VARCHAR2(128) NOT NULL CONSTRAINT repo_tables_pk PRIMARY KEY,
        kind       VARCHAR2(10)  NOT NULL,
        key_cols   VARCHAR2(400) NOT NULL,
        load_no    NUMBER        NOT NULL)]');

    mk('PULL_LOG', q'[CREATE TABLE awrrepo.pull_log (
        pull_id      NUMBER GENERATED ALWAYS AS IDENTITY CONSTRAINT pull_log_pk PRIMARY KEY,
        alias        VARCHAR2(20) NOT NULL,
        dbid         NUMBER       NOT NULL,
        started      DATE         NOT NULL,
        ended        DATE,
        status       VARCHAR2(10) NOT NULL,
        from_snap_id NUMBER,
        to_snap_id   NUMBER,
        snapshots    NUMBER DEFAULT 0 NOT NULL,
        batches      NUMBER DEFAULT 0 NOT NULL,
        message      VARCHAR2(4000))]');
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN awrrepo.pull_log.status IS 'RUNNING, OK, GAP (worked, but the source had purged snapshots before they were pulled), FAILED, or KILLED (the session ended first; set by the next pull)']';
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN awrrepo.pull_log.to_snap_id IS 'Last snapshot committed; a failed pull keeps its finished batches']';
    mk('PULL_LOG_TABLE', q'[CREATE TABLE awrrepo.pull_log_table (
        pull_id    NUMBER        NOT NULL,
        table_name VARCHAR2(128) NOT NULL,
        n_rows     NUMBER        NOT NULL,
        read_s     NUMBER        NOT NULL,
        write_s    NUMBER        NOT NULL,
        CONSTRAINT pull_log_table_pk PRIMARY KEY (pull_id, table_name))]');
    mk('PURGE_LOG', q'[CREATE TABLE awrrepo.purge_log (
        purge_id  NUMBER GENERATED ALWAYS AS IDENTITY CONSTRAINT purge_log_pk PRIMARY KEY,
        alias     VARCHAR2(20) NOT NULL,
        started   DATE         NOT NULL,
        ended     DATE,
        status    VARCHAR2(10) NOT NULL,
        cut       DATE         NOT NULL,
        snapshots NUMBER DEFAULT 0 NOT NULL,
        n_rows    NUMBER DEFAULT 0 NOT NULL,
        message   VARCHAR2(4000))]');
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN awrrepo.purge_log.status IS 'RUNNING, OK, FAILED or KILLED, as in PULL_LOG']';
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN awrrepo.purge_log.cut IS 'Snapshots that began before this were removed; MESSAGE says so when some stay']';
    DBMS_OUTPUT.PUT_LINE('schema AWRREPO in tablespace ' || v_ts);
END;
/
@@repo/ddl/tables.sql
SET DEFINE '&'
@@repo/admin_pkg.sql
@@repo/pull_pkg.sql
@@repo/purge_pkg.sql

DECLARE
    v_bad PLS_INTEGER := 0;
BEGIN
    FOR e IN (SELECT name, type, line, text FROM dba_errors WHERE owner = 'AWRREPO' AND attribute = 'ERROR' ORDER BY name, type, sequence) LOOP
        DBMS_OUTPUT.PUT_LINE(e.type || ' ' || e.name || ' line ' || e.line || ': ' || e.text);
        v_bad := v_bad + 1;
    END LOOP;
    IF v_bad > 0 THEN
        RAISE_APPLICATION_ERROR(-20100, 'the packages do not compile');
    END IF;
    FOR s IN (SELECT alias FROM awrrepo.src_db) LOOP
        awrrepo.awr_admin.make_job(s.alias);
    END LOOP;
    awrrepo.awr_purge.make_job;
    DBMS_OUTPUT.PUT_LINE('repository installed. Next: repo/source_user.sql on a source, then repo/add_source.sql here.');
END;
/
EXIT
