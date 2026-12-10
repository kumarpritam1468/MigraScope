-- id: foreign-key/create-table-with-fk
-- expect: safe
-- table: users
-- description: A new table with an FK locks the referenced table briefly. Which mode?
-- @migration
SET lock_timeout = '2s';
CREATE TABLE payments (id bigint PRIMARY KEY, user_id bigint REFERENCES users (id));
