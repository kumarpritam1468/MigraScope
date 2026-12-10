-- id: drop-rename/rename-column
-- expect: unsafe
-- rule: rename-column
-- table: orders
-- description: Instant, but breaks app code using the old name.
-- @migration
ALTER TABLE orders RENAME COLUMN note TO remark;
