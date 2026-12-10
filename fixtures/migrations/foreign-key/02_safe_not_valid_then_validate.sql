-- id: foreign-key/not-valid-validate
-- expect: safe
-- table: orders
-- description: NOT VALID is catalog-only; VALIDATE scans under SHARE UPDATE EXCLUSIVE.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ADD CONSTRAINT orders_user_id_fk FOREIGN KEY (user_id) REFERENCES users (id) NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT orders_user_id_fk;
