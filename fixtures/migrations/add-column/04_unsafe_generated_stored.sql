-- id: add-column/generated-stored
-- expect: unsafe
-- rule: add-column-generated-stored
-- table: orders
-- description: A STORED generated column is computed for every row (rewrite).
-- @migration
ALTER TABLE orders ADD COLUMN amount_cents bigint GENERATED ALWAYS AS ((amount * 100)::bigint) STORED;
