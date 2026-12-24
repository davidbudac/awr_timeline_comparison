-- B-0 spike: removes everything the spike created on the database.
-- NOT RUN.  Later phases reuse the objects.  Run as SYSDBA in the CDB root
-- when they are no longer needed.
ALTER SESSION SET CONTAINER = pdb1;
DROP USER awr_spk_cdb1 CASCADE;              -- 24 DBA_HIST_* views, V$DATABASE, V$INSTANCE, ALL_USERS
DROP USER awrrepo_spk CASCADE;               -- all tables, indexes, database link AWR_SPK_SRC
DROP TABLESPACE awr_spk_ts INCLUDING CONTENTS AND DATAFILES;
ALTER SESSION SET CONTAINER = cdb$root;
DROP USER c##awrspk_src CASCADE;
-- On the VM, by hand: ~/awr_isrv_b0, ~/awrspk_out, ~/.awrspk.env, ~/.awrspk_*
