-- id: drop-rename/drop-column
-- expect: unsafe
-- rule: drop-column
-- table: orders
-- description: Instant, but breaks app code still reading the column.
-- @migration
ALTER TABLE orders DROP COLUMN note;
