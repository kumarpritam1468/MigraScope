-- id: alter-type/timestamp-to-timestamptz-utc
-- expect: depends
-- rule: alter-column-type
-- table: orders
-- min_pg: 12
-- description: timestamp -> timestamptz skips the rewrite on PG 12+ only when the session TimeZone is UTC.
-- @setup
SET TimeZone = 'UTC';
-- @migration
ALTER TABLE orders ALTER COLUMN placed_at TYPE timestamptz;
