# Fixtures

## `migrations/`

One SQL file per scenario, grouped by operation family:
`migrations/<family>/<NN>_<safe|unsafe|depends>_<short_name>.sql`.

Each file starts with a header of `-- key: value` lines, then optional sections:

```sql
-- id: add-column/volatile-default      # unique, stable id (used in truth output and tests)
-- expect: unsafe                       # safe | unsafe | depends
-- rule: add-column-volatile-default    # rule the analyzer should report (unsafe/depends only)
-- table: orders                        # main table the scenario is about
-- min_pg: 11                           # optional: oldest major version where it applies
-- transactional: false                 # optional: the migration cannot run in one transaction
-- harness: false                       # optional: analyzer-only, the truth harness skips it
-- description: one line of why
-- @setup
-- statements run before measuring (not part of the migration)
-- @migration
-- the migration itself; every statement is measured
```

Every fixture runs against `base-schema.sql` (tables `users`, `orders`, an
enum `order_kind`, and the materialized view `order_totals`).

## `stats/`

Example production statistics in the stats JSON format
(draft `schemaVersion: 0`; finalised in Step 4.1).
Small, medium and large variants of the same schema.
