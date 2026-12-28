import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("./runtime.mjs", import.meta.url));
const order = ["auto", "browser-overlay", "browser-overlay", "auto", "auto", "browser-overlay"];
const median = values => [...values].sort((a,b) => a-b)[1];

export function summarize(reports) {
  assert.deepEqual(reports.map(r => r.sceneRenderer), order);
  const { runs, sceneRenderer, ...environment } = reports[0];
  const measurements = {};
  for (const { runs, sceneRenderer, ...metadata } of reports) {
    assert.deepEqual(metadata, environment, "Runtime fixture or host changed between measurements");
    assert.deepEqual(runs.map(r => r.name), ["ingest","inspect","cold","repeat","apply","revision"]);
    (measurements[sceneRenderer] ??= []).push(runs);
  }
  const summary = {};
  for (const [mode, trials] of Object.entries(measurements)) {
    summary[mode] = {};
    for (const name of ["cold","repeat","revision"]) {
      const rows = trials.map(run => run.find(r => r.name === name));
      assert.ok(rows.every(r => r.peakKiB && r.samples > 0), "Render finished before a memory sample");
      summary[mode][name] = {
        medianMs: median(rows.map(r => r.elapsedMs)),
        medianPeakKiB: median(rows.map(r => r.peakKiB)),
        ...(name === "revision" && { medianApplyAndExportMs: median(trials.map((run,i) =>
          run.find(r => r.name === "apply").elapsedMs + rows[i].elapsedMs)) }),
      };
    }
  }
  return { ...environment, order, summary, measurements };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.ok(!process.argv.includes("--review-dir"),"Retain an individual runtime.mjs attempt for review");
  const reports = order.map((mode,index) => {
    try {
      return JSON.parse(execFileSync(process.execPath, [
        runner, ...(mode === "auto" ? [] : ["--browser-overlay"]), ...process.argv.slice(2),
      ], { encoding:"utf8",stdio:"pipe" }));
    } catch (error) {
      if (process.argv.length===2) throw error;
      // execFileSync embeds the caller's recording path in its error.
      const stage=/Recording profile failed at ([a-z-]+)/.exec(error.stderr??"")?.[1]??"setup";
      throw new Error("Recording comparison trial "+(index+1)+" ("+mode+") failed at "+stage);
    }
  });
  console.log(JSON.stringify(summarize(reports), null, 2));
}
