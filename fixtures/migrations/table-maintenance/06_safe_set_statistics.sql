-- id: table-maintenance/set-statistics
-- expect: safe
-- table: orders
-- description: Per-column statistics target is catalog-only.
-- @migration
ALTER TABLE orders ALTER COLUMN status SET STATISTICS 500;
