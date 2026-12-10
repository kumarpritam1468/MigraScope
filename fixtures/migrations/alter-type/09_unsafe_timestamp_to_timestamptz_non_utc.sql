-- id: alter-type/timestamp-to-timestamptz-non-utc
-- expect: unsafe
-- rule: alter-column-type
-- table: orders
-- description: With a non-UTC TimeZone the conversion changes values, so it rewrites.
-- @setup
SET TimeZone = 'Asia/Kolkata';
-- @migration
ALTER TABLE orders ALTER COLUMN placed_at TYPE timestamptz;
