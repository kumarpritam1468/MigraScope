-- id: foreign-key/validated
-- expect: unsafe
-- rule: add-foreign-key-validated
-- table: orders
-- description: Validated FK: SHARE ROW EXCLUSIVE on both tables while the child is scanned.
-- @migration
ALTER TABLE orders ADD CONSTRAINT orders_user_id_fk FOREIGN KEY (user_id) REFERENCES users (id);
