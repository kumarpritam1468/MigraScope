-- id: unique-pk/add-primary-key
-- expect: unsafe
-- rule: add-primary-key
-- table: audit_log
-- description: ADD PRIMARY KEY on a nullable column: implicit SET NOT NULL scan plus index build, under ACCESS EXCLUSIVE.
-- @setup
CREATE TABLE audit_log (id bigint, msg text);
INSERT INTO audit_log SELECT g, 'msg ' || g FROM generate_series(1, 20000) g;
-- @migration
ALTER TABLE audit_log ADD PRIMARY KEY (id);
