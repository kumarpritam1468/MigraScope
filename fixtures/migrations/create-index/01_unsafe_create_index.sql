-- id: create-index/plain
-- expect: unsafe
-- rule: create-index-non-concurrent
-- table: orders
-- description: CREATE INDEX takes SHARE: blocks all writes for the whole build.
-- @migration
CREATE INDEX orders_user_id_idx ON orders (user_id);
