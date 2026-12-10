-- id: add-column/nullable
-- expect: safe
-- table: orders
-- description: Nullable column without a default is a catalog-only change.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ADD COLUMN coupon text;
