-- id: index-maintenance/drop-index
-- expect: unsafe
-- rule: drop-index-non-concurrent
-- table: orders
-- description: DROP INDEX takes ACCESS EXCLUSIVE on the table.
-- @migration
DROP INDEX orders_note_idx;
