import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "./store.mjs";

test("txn records keep optional sellerId (and unknown fields) verbatim; old records without it stay valid", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pindou-hub-seller-"));
  const store = openStore(dir);
  try {
    const withSeller = { id: "t1", code: "A1", delta: 1000, kind: "purchase", unitPrice: 0.002, sellerId: "s-1", at: 1, updatedAt: 1 };
    const without = { id: "t2", code: "A1", delta: 500, kind: "purchase", at: 2, updatedAt: 2 };
    const accepted = store.applyChanges([
      { collection: "txns", id: "t1", updatedAt: 1, data: withSeller },
      { collection: "txns", id: "t2", updatedAt: 2, data: without }
    ], "pc");
    assert.equal(accepted, 2);
    const { changes } = store.changesSince(0);
    assert.deepEqual(changes.find((c) => c.id === "t1").data, withSeller);
    assert.deepEqual(changes.find((c) => c.id === "t2").data, without);
    assert.ok(!("sellerId" in changes.find((c) => c.id === "t2").data));
    // 后写者胜时整条替换：另一台设备改成没有卖家，不会残留旧值
    store.applyChanges([{ collection: "txns", id: "t1", updatedAt: 5, data: { ...withSeller, sellerId: undefined, updatedAt: 5 } }], "phone");
    assert.ok(!("sellerId" in store.changesSince(0).changes.find((c) => c.id === "t1").data));
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
