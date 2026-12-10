-- id: unique-pk/primary-key-using-index
-- expect: safe
-- table: audit_log
-- transactional: false
-- min_pg: 12
-- description: NOT NULL via CHECK, unique index concurrently, then PRIMARY KEY USING INDEX.
-- @setup
CREATE TABLE audit_log (id bigint, msg text);
INSERT INTO audit_log SELECT g, 'msg ' || g FROM generate_series(1, 20000) g;
-- @migration
SET lock_timeout = '2s';
ALTER TABLE audit_log ADD CONSTRAINT audit_log_id_nn CHECK (id IS NOT NULL) NOT VALID;
ALTER TABLE audit_log VALIDATE CONSTRAINT audit_log_id_nn;
ALTER TABLE audit_log ALTER COLUMN id SET NOT NULL;
CREATE UNIQUE INDEX CONCURRENTLY audit_log_id_uq ON audit_log (id);
ALTER TABLE audit_log ADD CONSTRAINT audit_log_pkey PRIMARY KEY USING INDEX audit_log_id_uq;
ALTER TABLE audit_log DROP CONSTRAINT audit_log_id_nn;
