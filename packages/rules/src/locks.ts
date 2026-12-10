/**
 * PostgreSQL table-level lock modes and their conflict matrix.
 * Source: https://www.postgresql.org/docs/current/explicit-locking.html (Table 13.2)
 * Mode names match `pg_locks.mode`.
 */

export const LOCK_MODES = [
  "AccessShareLock",
  "RowShareLock",
  "RowExclusiveLock",
  "ShareUpdateExclusiveLock",
  "ShareLock",
  "ShareRowExclusiveLock",
  "ExclusiveLock",
  "AccessExclusiveLock",
] as const;

export type LockMode = (typeof LOCK_MODES)[number];

export const LOCK_SHORT: Record<LockMode, string> = {
  AccessShareLock: "AS",
  RowShareLock: "RS",
  RowExclusiveLock: "RE",
  ShareUpdateExclusiveLock: "SUE",
  ShareLock: "S",
  ShareRowExclusiveLock: "SRE",
  ExclusiveLock: "E",
  AccessExclusiveLock: "AE",
};

/** For each requested mode, the held modes it conflicts with. */
const CONFLICTS: Record<LockMode, readonly LockMode[]> = {
  AccessShareLock: ["AccessExclusiveLock"],
  RowShareLock: ["ExclusiveLock", "AccessExclusiveLock"],
  RowExclusiveLock: ["ShareLock", "ShareRowExclusiveLock", "ExclusiveLock", "AccessExclusiveLock"],
  ShareUpdateExclusiveLock: [
    "ShareUpdateExclusiveLock",
    "ShareLock",
    "ShareRowExclusiveLock",
    "ExclusiveLock",
    "AccessExclusiveLock",
  ],
  ShareLock: [
    "RowExclusiveLock",
    "ShareUpdateExclusiveLock",
    "ShareRowExclusiveLock",
    "ExclusiveLock",
    "AccessExclusiveLock",
  ],
  ShareRowExclusiveLock: [
    "RowExclusiveLock",
    "ShareUpdateExclusiveLock",
    "ShareLock",
    "ShareRowExclusiveLock",
    "ExclusiveLock",
    "AccessExclusiveLock",
  ],
  ExclusiveLock: [
    "RowShareLock",
    "RowExclusiveLock",
    "ShareUpdateExclusiveLock",
    "ShareLock",
    "ShareRowExclusiveLock",
    "ExclusiveLock",
    "AccessExclusiveLock",
  ],
  AccessExclusiveLock: [...LOCK_MODES],
};

export function isLockMode(value: string): value is LockMode {
  return (LOCK_MODES as readonly string[]).includes(value);
}

export function conflicts(requested: LockMode, held: LockMode): boolean {
  return CONFLICTS[requested].includes(held);
}

/** Does holding `mode` block plain SELECTs (ACCESS SHARE)? */
export function blocksReads(mode: LockMode): boolean {
  return conflicts("AccessShareLock", mode);
}

/** Does holding `mode` block INSERT/UPDATE/DELETE (ROW EXCLUSIVE)? */
export function blocksWrites(mode: LockMode): boolean {
  return conflicts("RowExclusiveLock", mode);
}

export function lockRank(mode: LockMode): number {
  return LOCK_MODES.indexOf(mode);
}

/** Strongest mode by the conventional ordering (each step conflicts with a superset of traffic). */
export function strongest(modes: Iterable<LockMode>): LockMode | undefined {
  let best: LockMode | undefined;
  for (const m of modes) {
    if (best === undefined || lockRank(m) > lockRank(best)) best = m;
  }
  return best;
}
