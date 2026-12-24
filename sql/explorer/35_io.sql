--
-- sql/explorer/35_io.sql -- explorer report, data part "io"
--
--   seg     DBA_HIST_SEG_STAT (group: segment name as section 14 writes it,
--           type, tablespace): physical blocks read and written, physical
--           read and write requests; rows with none of them are left out
--   file    DBA_HIST_FILESTATXS and DBA_HIST_TEMPSTATXS (group: data / temp,
--           file number, creation SCN, file name, tablespace, block size):
--           reads, writes, blocks read, blocks written
--   ftype   DBA_HIST_IOSTAT_FILETYPE (group: file type): small + large MB
--           read and written, requests
--
-- Consumed substitution variables: those of sql/lib/ix_put.plsql.
--
SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

DECLARE
    @@sql/lib/ix_put.plsql
BEGIN
    ix_open;
    ix_tab('seg', 'pr,pw,rr,wr', q'[
        , o AS (
            SELECT dbid, ts#, obj#, dataobj#, owner, object_name, subobject_name, tablespace_name, object_type,
                   ROW_NUMBER() OVER (PARTITION BY dbid, ts#, obj#, dataobj# ORDER BY NULL) AS rn
            FROM   dba_hist_seg_stat_obj WHERE dbid IN (~dbid_list)
        ),
        q AS (
            SELECT s.di, s.snap_id, v.dbid, v.ts#, v.obj#, v.dataobj#,
                   SUM(NVL(v.physical_reads_delta, 0)) AS pr, SUM(NVL(v.physical_writes_delta, 0)) AS pw,
                   SUM(NVL(v.physical_read_requests_delta, 0)) AS rr, SUM(NVL(v.physical_write_requests_delta, 0)) AS wr
            FROM   ix_s s JOIN dba_hist_seg_stat v
              ON   v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number
            WHERE  v.dbid IN (~dbid_list)
              AND (v.physical_reads_delta <> 0 OR v.physical_writes_delta <> 0
                   OR v.physical_read_requests_delta <> 0 OR v.physical_write_requests_delta <> 0)
            GROUP BY s.di, s.snap_id, v.dbid, v.ts#, v.obj#, v.dataobj#
        ),
        n AS (
            SELECT NVL(o.owner, '(unknown)') || '.' || NVL(o.object_name, 'OBJ#' || TO_CHAR(q.obj#))
                   || CASE WHEN o.subobject_name IS NOT NULL THEN '.' || o.subobject_name END
                   || CHR(9) || NVL(o.object_type, '(unknown)') || CHR(9) || NVL(o.tablespace_name, '(unknown)') AS g,
                   q.di, q.snap_id, q.pr, q.pw, q.rr, q.wr
            FROM   q LEFT JOIN o
              ON   o.dbid = q.dbid AND o.ts# = q.ts# AND o.obj# = q.obj# AND o.dataobj# = q.dataobj# AND o.rn = 1
        )
        SELECT g, di, snap_id, SUM(pr) || CHR(9) || SUM(pw) || CHR(9) || SUM(rr) || CHR(9) || SUM(wr)
        FROM   n GROUP BY g, di, snap_id ORDER BY g, di, snap_id]');
    ix_cum('file', 'rd,wr,brd,bwr', q'[(
            SELECT 'data' AS ftag, dbid, snap_id, instance_number, file#, creation_change#, filename, tsname, block_size,
                   phyrds, phywrts, phyblkrd, phyblkwrt FROM dba_hist_filestatxs WHERE dbid IN (~dbid_list)
            UNION ALL
            SELECT 'temp', dbid, snap_id, instance_number, file#, creation_change#, filename, tsname, block_size,
                   phyrds, phywrts, phyblkrd, phyblkwrt FROM dba_hist_tempstatxs WHERE dbid IN (~dbid_list))]',
        q'[v.ftag || CHR(9) || TO_CHAR(v.file#) || CHR(9) || TO_CHAR(v.creation_change#) || CHR(9) || v.filename
           || CHR(9) || v.tsname || CHR(9) || TO_CHAR(NVL(v.block_size, 8192))]',
        ix_lst_t('v.phyrds', 'v.phywrts', 'v.phyblkrd', 'v.phyblkwrt'), '1 = 1');
    ix_cum('ftype', 'rmb,wmb,rr,wr', 'dba_hist_iostat_filetype', 'v.filetype_name',
        ix_lst_t('NVL(v.small_read_megabytes, 0) + NVL(v.large_read_megabytes, 0)',
                 'NVL(v.small_write_megabytes, 0) + NVL(v.large_write_megabytes, 0)',
                 'NVL(v.small_read_reqs, 0) + NVL(v.large_read_reqs, 0)',
                 'NVL(v.small_write_reqs, 0) + NVL(v.large_write_reqs, 0)'), '1 = 1');
    ix_close('io');
END;
/
