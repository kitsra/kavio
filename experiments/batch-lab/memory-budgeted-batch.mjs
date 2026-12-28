/**
 * Experimental scheduler for Kavio render jobs.
 *
 * It is deliberately separate from packages/render. Each job declares a
 * conservative working-set estimate, and the scheduler only starts it when
 * doing so keeps the total reserved bytes under the configured budget.
 */
export class MemoryBudgetedBatch {
  #limit;
  #running = 0;
  #reserved = 0;
  #maxConcurrent;

  constructor({ maxConcurrent = 1, memoryBudgetBytes }) {
    if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) throw new TypeError("maxConcurrent must be a positive integer");
    if (!Number.isSafeInteger(memoryBudgetBytes) || memoryBudgetBytes < 1) throw new TypeError("memoryBudgetBytes must be a positive safe integer");
    this.#maxConcurrent = maxConcurrent;
    this.#limit = memoryBudgetBytes;
  }

  /** Jobs retain input order in results. A job larger than the budget fails closed. */
  async run(jobs) {
    if (!Array.isArray(jobs)) throw new TypeError("jobs must be an array");
    if (this.#running) throw new Error("A batch is already running on this scheduler");
    let peak = 0;
    const results = Array(jobs.length);
    const pending = jobs.map((job, index) => ({ ...job, index }));
    const errors = [];
    let resolveDone;
    const done = new Promise(resolve => { resolveDone = resolve; });

    const launch = () => {
      for (let i = 0; i < pending.length && this.#running < this.#maxConcurrent;) {
        const job = pending[i];
        if (!Number.isSafeInteger(job.estimatedBytes) || job.estimatedBytes < 1 || typeof job.run !== "function") {
          errors.push(new TypeError(`Invalid job ${job.id ?? job.index}`));
          pending.splice(i, 1);
          continue;
        }
        if (job.estimatedBytes > this.#limit) {
          errors.push(new RangeError(`Job ${job.id ?? job.index} reserves ${job.estimatedBytes} bytes, above budget ${this.#limit}`));
          pending.splice(i, 1);
          continue;
        }
        if (this.#reserved + job.estimatedBytes > this.#limit) { i++; continue; }
        pending.splice(i, 1);
        this.#running++;
        this.#reserved += job.estimatedBytes;
        peak = Math.max(peak, this.#reserved);
        Promise.resolve().then(job.run).then(value => { results[job.index] = value; }, error => { errors.push(error); }).finally(() => {
          this.#running--;
          this.#reserved -= job.estimatedBytes;
          launch();
        });
      }
      if (pending.length === 0 && this.#running === 0) resolveDone();
    };
    launch();
    await done;
    if (errors.length) throw new AggregateError(errors, "One or more batch jobs failed");
    return { results, peakReservedBytes: peak };
  }
}

/** Conservative RGB24 output plus RGBA retained surfaces and encoder headroom. */
export function estimateNativeJobBytes({ width, height, retainedSurfacePixels = 0, encoderHeadroomBytes = 64 * 1024 * 1024 }) {
  if (![width, height, retainedSurfacePixels, encoderHeadroomBytes].every(Number.isSafeInteger) || width < 1 || height < 1 || retainedSurfacePixels < 0 || encoderHeadroomBytes < 0) throw new TypeError("invalid dimensions or memory estimate");
  const bytes = width * height * 3 + retainedSurfacePixels * 4 + encoderHeadroomBytes;
  if (!Number.isSafeInteger(bytes)) throw new RangeError("memory estimate overflow");
  return bytes;
}
