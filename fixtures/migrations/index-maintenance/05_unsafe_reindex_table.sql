-- id: index-maintenance/reindex-table
-- expect: unsafe
-- rule: reindex-non-concurrent
-- table: orders
-- description: Rebuilds every index of the table.
-- @migration
REINDEX TABLE orders;
