-- id: index-maintenance/reindex-concurrently
-- expect: safe
-- table: orders
-- transactional: false
-- min_pg: 12
-- description: REINDEX CONCURRENTLY (PG 12+).
-- @migration
REINDEX INDEX CONCURRENTLY orders_note_idx;
