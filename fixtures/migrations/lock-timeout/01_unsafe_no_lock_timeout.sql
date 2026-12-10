-- id: lock-timeout/missing
-- expect: unsafe
-- rule: missing-lock-timeout
-- table: orders
-- description: Catalog-only, but without lock_timeout it can queue behind a long query and stall the table.
-- @migration
ALTER TABLE orders ADD COLUMN coupon text;
