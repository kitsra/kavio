import assert from "node:assert/strict";
import test from "node:test";
import { MemoryBudgetedBatch, estimateNativeJobBytes } from "./memory-budgeted-batch.mjs";

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test("never exceeds the declared memory budget", async () => {
  let active = 0;
  let peak = 0;
  const batch = new MemoryBudgetedBatch({ maxConcurrent: 3, memoryBudgetBytes: 10 });
  const result = await batch.run([6, 6, 4].map((estimatedBytes, i) => ({ id: i, estimatedBytes, run: async () => {
    active += estimatedBytes; peak = Math.max(peak, active); await pause(8); active -= estimatedBytes; return i;
  } })));
  assert.deepEqual(result.results, [0, 1, 2]);
  assert.equal(peak, 10);
  assert.equal(result.peakReservedBytes, 10);
});

test("preserves output order and rejects unsafe work", async () => {
  const batch = new MemoryBudgetedBatch({ maxConcurrent: 2, memoryBudgetBytes: 5 });
  const result = await batch.run([
    { id: "slow", estimatedBytes: 3, run: async () => { await pause(10); return "slow"; } },
    { id: "fast", estimatedBytes: 2, run: async () => "fast" }
  ]);
  assert.deepEqual(result.results, ["slow", "fast"]);
  await assert.rejects(() => batch.run([{ id: "too-large", estimatedBytes: 6, run() {} }]), AggregateError);
});

test("estimates frame, retained surface, and encoder memory", () => {
  assert.equal(estimateNativeJobBytes({ width: 100, height: 50, retainedSurfacePixels: 2_000, encoderHeadroomBytes: 100 }), 23_100);
});

test("overlapping calls fail promptly and reservations reset after errors", async () => {
  const batch = new MemoryBudgetedBatch({ maxConcurrent: 1, memoryBudgetBytes: 10 });
  const first = batch.run([{ estimatedBytes: 10, run() { throw new Error("failed"); } }]);
  await assert.rejects(batch.run([]), /already running/);
  await assert.rejects(first, AggregateError);
  const retry = await batch.run([{ estimatedBytes: 1, run: () => 42 }]);
  assert.deepEqual(retry, { results: [42], peakReservedBytes: 1 });
  assert.throws(() => estimateNativeJobBytes({ width: Number.MAX_SAFE_INTEGER, height: 2 }), /overflow/);
});
