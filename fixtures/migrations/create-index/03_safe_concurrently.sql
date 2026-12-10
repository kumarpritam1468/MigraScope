-- id: create-index/concurrently
-- expect: safe
-- table: orders
-- transactional: false
-- description: CREATE INDEX CONCURRENTLY takes SHARE UPDATE EXCLUSIVE (writes continue).
-- @migration
CREATE INDEX CONCURRENTLY orders_user_id_idx ON orders (user_id);
