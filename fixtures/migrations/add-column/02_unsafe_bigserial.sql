-- id: add-column/bigserial
-- expect: unsafe
-- rule: add-column-volatile-default
-- table: orders
-- description: serial/bigserial defaults to nextval(), which is volatile, so the table is rewritten.
-- @migration
ALTER TABLE orders ADD COLUMN seq bigserial;
