import { describe, expect, it } from "vitest";
import {
  LOCK_MODES,
  blocksReads,
  blocksWrites,
  conflicts,
  strongest,
  type LockMode,
} from "./locks.js";

describe("lock conflict matrix", () => {
  it("is symmetric", () => {
    for (const a of LOCK_MODES) {
      for (const b of LOCK_MODES) {
        expect(conflicts(a, b), `${a} vs ${b}`).toBe(conflicts(b, a));
      }
    }
  });

  it("matches the documented self-conflicts", () => {
    const selfConflicting: LockMode[] = [
      "ShareUpdateExclusiveLock",
      "ShareRowExclusiveLock",
      "ExclusiveLock",
      "AccessExclusiveLock",
    ];
    for (const m of LOCK_MODES) {
      expect(conflicts(m, m), m).toBe(selfConflicting.includes(m));
    }
  });

  it("classifies read/write blocking", () => {
    expect(LOCK_MODES.filter(blocksReads)).toEqual(["AccessExclusiveLock"]);
    expect(LOCK_MODES.filter(blocksWrites)).toEqual([
      "ShareLock",
      "ShareRowExclusiveLock",
      "ExclusiveLock",
      "AccessExclusiveLock",
    ]);
  });

  it("each stronger mode conflicts with a superset of the weaker one's conflicts", () => {
    for (let i = 1; i < LOCK_MODES.length; i++) {
      const weaker = LOCK_MODES[i - 1]!;
      const stronger = LOCK_MODES[i]!;
      // SUE -> S is the one exception: SUE conflicts with SHARE but SHARE does not
      // conflict with SHARE, so S's conflict set is not a superset of SUE's.
      if (weaker === "ShareUpdateExclusiveLock") continue;
      for (const held of LOCK_MODES) {
        if (conflicts(weaker, held))
          expect(conflicts(stronger, held), `${stronger}/${held}`).toBe(true);
      }
    }
  });

  it("picks the strongest mode", () => {
    expect(strongest(["RowExclusiveLock", "AccessShareLock", "ShareLock"])).toBe("ShareLock");
    expect(strongest([])).toBeUndefined();
  });
});
