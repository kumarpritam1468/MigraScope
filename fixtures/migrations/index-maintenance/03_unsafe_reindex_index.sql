-- id: index-maintenance/reindex-index
-- expect: unsafe
-- rule: reindex-non-concurrent
-- table: orders
-- description: REINDEX blocks writes to the table and reads that use the index.
-- @migration
REINDEX INDEX orders_note_idx;
