-- id: add-column/identity
-- expect: unsafe
-- rule: add-column-volatile-default
-- table: orders
-- description: Adding an identity column fills every existing row from a sequence (rewrite).
-- @migration
ALTER TABLE orders ADD COLUMN ident bigint GENERATED ALWAYS AS IDENTITY;
