import { performance } from "node:perf_hooks";
import { MemoryBudgetedBatch, estimateNativeJobBytes } from "./memory-budgeted-batch.mjs";

const jobs = Number(process.env.KAVIO_BATCH_LAB_JOBS ?? 6);
const parallel = Number(process.env.KAVIO_BATCH_LAB_PARALLEL ?? 3);
const bytes = estimateNativeJobBytes({ width: 1920, height: 1080, retainedSurfacePixels: 1920 * 1080 * 2, encoderHeadroomBytes: 16 * 1024 * 1024 });
const task = index => ({ id: `synthetic-${index}`, estimatedBytes: bytes, run: async () => {
  // Exercise scheduler overhead and a real CPU allocation without rendering files.
  const pixels = new Uint8Array(4 * 1024 * 1024);
  for (let i = index; i < pixels.length; i += 4096) pixels[i] = i & 255;
  await new Promise(resolve => setTimeout(resolve, 12));
  return pixels[0];
} });

async function measured(label, scheduler) {
  const start = performance.now();
  const report = await scheduler.run(Array.from({ length: jobs }, (_, i) => task(i)));
  console.log(JSON.stringify({ label, jobs, elapsedMs: Math.round(performance.now() - start), peakReservedMiB: +(report.peakReservedBytes / 1024 / 1024).toFixed(1) }));
}
await measured("serial", new MemoryBudgetedBatch({ maxConcurrent: 1, memoryBudgetBytes: bytes }));
await measured("budgeted", new MemoryBudgetedBatch({ maxConcurrent: parallel, memoryBudgetBytes: bytes * parallel }));
