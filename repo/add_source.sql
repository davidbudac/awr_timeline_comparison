-- repo/add_source.sql -- adds one source database to the repository.
--   sqlplus <dba>@<repository PDB> @repo/add_source.sql <alias> <connect> <user> [dbid] [days] [NOPDB]
-- from the project root (the file it includes is found from there).
--
--   alias    1 to 20 letters, digits or _, e.g. PROD1.  The reader is AWR_PROD1
--   connect  what the REPOSITORY database resolves: "//host:1521/service" or a
--            name of its tnsnames.ora
--   user     the account made by repo/source_user.sql on the source
--   dbid     only when the source shows several AWR histories (a PDB can see
--            its own and the root's): the script lists them and stops
--   days     how far back the first pull goes (default: all the source has)
--   NOPDB    the source is a CDB root that really has no PDB
-- Use "" for an argument to leave out.  Two passwords are asked for: the
-- source user's, and one for the new reader AWR_<ALIAS>.
--
-- Checks first, and stores nothing when one fails: the link works, every view
-- is readable, the columns equal the repository's, CONTAINER_DATA is there on
-- a CDB root, the DBID is not registered yet.  Different clocks only warn.
-- Creates, in this database only: the private link AWR_SRC_<ALIAS> of AWRREPO,
-- a row in SRC_DB and SRC_LOCK, the names V$INSTANCE and ALL_USERS show, and
-- the account AWR_<ALIAS> with CREATE SESSION, SELECT on the repository tables,
-- and the views the report reads; the scheduler job AWR_PULL_<ALIAS>.
-- Pulls nothing: run  EXEC awrrepo.awr_pull.pull('<ALIAS>')  next.  The job
-- waits for that first pull, and does all later ones.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED LINESIZE 200 DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
WHENEVER OSERROR EXIT FAILURE ROLLBACK
SET TERMOUT OFF
COLUMN c1 NEW_VALUE 1 NOPRINT
COLUMN c2 NEW_VALUE 2 NOPRINT
COLUMN c3 NEW_VALUE 3 NOPRINT
COLUMN c4 NEW_VALUE 4 NOPRINT
COLUMN c5 NEW_VALUE 5 NOPRINT
COLUMN c6 NEW_VALUE 6 NOPRINT
SELECT '' AS c1, '' AS c2, '' AS c3, '' AS c4, '' AS c5, '' AS c6 FROM dual WHERE 1 = 0;
SET TERMOUT ON
ACCEPT awr_src_pw CHAR PROMPT 'Password of &3 on the source: ' HIDE
ACCEPT awr_rdr_pw CHAR PROMPT 'Password for the new reader AWR_&1: ' HIDE
VARIABLE src_pw VARCHAR2(128)
VARIABLE rdr_pw VARCHAR2(128)
BEGIN /* awr_typed_password */
    :src_pw := q'"&awr_src_pw"';
    :rdr_pw := q'"&awr_rdr_pw"';
END;
/
UNDEFINE awr_src_pw
UNDEFINE awr_rdr_pw
@@repo/lib/forget_passwords.sql

DECLARE
    v_alias  VARCHAR2(200) := UPPER(TRIM('&1'));
    v_reader VARCHAR2(200) := 'AWR_' || UPPER(TRIM('&1'));
    v_dbid   VARCHAR2(200) := TRIM('&4');
    v_days   VARCHAR2(200) := TRIM('&5');
    v_link   VARCHAR2(261);
    v_src    awrrepo.awr_admin.source_t;
    v_n      PLS_INTEGER;
    v_user   BOOLEAN := FALSE;
    v_msg    VARCHAR2(2000);

    PROCEDURE stop(p_msg VARCHAR2) IS
    BEGIN
        RAISE_APPLICATION_ERROR(-20100, p_msg);
    END stop;
BEGIN
    IF v_alias IS NULL OR NOT REGEXP_LIKE(v_alias, '^[A-Z][A-Z0-9_]{0,19}$') THEN
        stop('the alias must be 1 to 20 letters, digits or _, starting with a letter');
    END IF;
    IF NOT REGEXP_LIKE(NVL(v_dbid, '1'), '^[0-9]+$') OR NOT REGEXP_LIKE(NVL(v_days, '1'), '^[0-9]+(\.[0-9]+)?$') THEN
        stop('dbid and days must be numbers');
    END IF;
    IF :rdr_pw IS NULL OR INSTR(:rdr_pw, '"') > 0 THEN
        stop('the reader needs a password, without a double quote');
    END IF;
    SELECT COUNT(*) INTO v_n FROM awrrepo.src_db WHERE alias = v_alias;
    IF v_n > 0 THEN
        stop('source ' || v_alias || ' is already registered (repo/drop_source.sql removes it)');
    END IF;
    SELECT COUNT(*) INTO v_n FROM dba_users WHERE username = v_reader;
    IF v_n > 0 THEN
        stop('the account ' || v_reader || ' exists already: choose another alias, or drop it');
    END IF;

    v_link := awrrepo.awr_admin.create_link(v_alias, TRIM('&3'), :src_pw, TRIM('&2'));
    BEGIN
        v_src := awrrepo.awr_admin.check_source(v_link, TO_NUMBER(v_dbid), UPPER(NVL(TRIM('&6'), 'x')) = 'NOPDB');

        EXECUTE IMMEDIATE 'CREATE USER ' || v_reader || ' IDENTIFIED BY "' || :rdr_pw || '"';
        v_user := TRUE;
        EXECUTE IMMEDIATE 'GRANT CREATE SESSION TO ' || v_reader;
        awrrepo.awr_admin.register(v_alias, v_link, v_src, TO_NUMBER(v_days, '99999D99', 'NLS_NUMERIC_CHARACTERS=''.,'''));
        FOR t IN (SELECT table_name AS n FROM awrrepo.repo_tables UNION ALL
                  SELECT 'SRC_DB' FROM dual UNION ALL SELECT 'SRC_INSTANCE' FROM dual UNION ALL SELECT 'SRC_USERS' FROM dual) LOOP
            EXECUTE IMMEDIATE 'GRANT SELECT ON awrrepo.' || t.n || ' TO ' || v_reader;
        END LOOP;
        v_n := 0;
        FOR t IN (SELECT table_name AS n FROM awrrepo.repo_tables UNION ALL
                  SELECT 'V$DATABASE' FROM dual UNION ALL SELECT 'V$INSTANCE' FROM dual UNION ALL SELECT 'ALL_USERS' FROM dual) LOOP
            EXECUTE IMMEDIATE 'CREATE VIEW ' || v_reader || '.' || t.n || ' AS ' || awrrepo.awr_admin.view_text(v_alias, t.n);
            v_n := v_n + 1;
        END LOOP;
        awrrepo.awr_admin.make_job(v_alias);
    EXCEPTION
        WHEN OTHERS THEN
            v_msg := SQLERRM;
            ROLLBACK;
            awrrepo.awr_admin.unregister(v_alias);
            IF v_user THEN
                EXECUTE IMMEDIATE 'DROP USER ' || v_reader || ' CASCADE';
            END IF;
            awrrepo.awr_admin.drop_link(v_link);
            stop(REGEXP_REPLACE(v_msg, '^ORA-201[0-9]{2}: ') || CHR(10) || 'Nothing was stored.');
    END;
    DBMS_OUTPUT.PUT_LINE('source ' || v_alias || ' added: link ' || v_link || ', reader ' || v_reader || ' with ' || v_n || ' views');
    DBMS_OUTPUT.PUT_LINE('next: EXEC awrrepo.awr_pull.pull(''' || v_alias || ''')   the job AWR_PULL_' || v_alias || ' goes on from there');
END;
/
EXIT
