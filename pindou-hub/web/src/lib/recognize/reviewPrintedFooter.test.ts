import { describe, expect, it } from "vitest";
import { capacityCompatibleChanges } from "./reviewPrintedFooter";

describe("printed quantity corrections on a filled board", () => {
  it("accepts a pair of observed corrections that move beads between codes", () => {
    const changes = [
      { code: "H2", value: 14, weight: 1000 },
      { code: "H1", value: 6, weight: 1000 },
    ];
    expect(capacityCompatibleChanges({ H2: 10, H1: 10 }, changes, 20))
      .toEqual(expect.arrayContaining(changes));
    expect(capacityCompatibleChanges({ H2: 10, H1: 10 }, [changes[0]], 20)).toEqual([]);
  });

  it("keeps an observed correction that reduces a shortfall and does not invent filler", () => {
    const supported = { code: "C1", value: 16, weight: 1000 };
    const over = { code: "C2", value: 50, weight: 1100 };
    expect(capacityCompatibleChanges({ C1: 14, C2: 1 }, [supported, over], 20)).toEqual([supported]);
  });
});
