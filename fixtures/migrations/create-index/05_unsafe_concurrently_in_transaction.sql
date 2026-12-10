-- id: create-index/concurrently-in-transaction
-- expect: unsafe
-- rule: concurrently-in-transaction
-- table: orders
-- harness: false
-- description: CONCURRENTLY inside BEGIN/COMMIT fails at runtime. Analyzer-only fixture.
-- @migration
BEGIN;
CREATE INDEX CONCURRENTLY orders_user_id_idx ON orders (user_id);
COMMIT;
