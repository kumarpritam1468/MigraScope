-- id: index-maintenance/drop-index-concurrently
-- expect: safe
-- table: orders
-- transactional: false
-- description: DROP INDEX CONCURRENTLY waits for readers instead of blocking them.
-- @migration
DROP INDEX CONCURRENTLY orders_note_idx;
