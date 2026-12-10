-- id: drop-rename/rename-table
-- expect: unsafe
-- rule: rename-table
-- table: orders
-- description: Instant, but breaks app code using the old name.
-- @migration
ALTER TABLE orders RENAME TO purchases;
