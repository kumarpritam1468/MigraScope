-- id: drop-rename/drop-table
-- expect: unsafe
-- rule: drop-table
-- table: legacy_events
-- description: ACCESS EXCLUSIVE and irreversible.
-- @setup
CREATE TABLE legacy_events (id bigint PRIMARY KEY, payload text);
INSERT INTO legacy_events SELECT g, 'p' FROM generate_series(1, 1000) g;
-- @migration
DROP TABLE legacy_events;
