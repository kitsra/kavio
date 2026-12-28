import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tasks } from "./cuts.mjs";

const engines = ["kavio","ffmpeg","remotion","hyperframes"];
const count = () => ({passed:0, failed:0, unavailable:0, pending:0, unsupported:0});
const present = value => typeof value === "string" && value.trim().length > 0;
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;

// Audit full runs only. Never count an unavailable runtime as an unsupported task.
export function checkComparison(report) {
  assert.equal(report.version,3);
  for (const key of ["cpu","platform","arch","node","conditions","sharedChecks","baselineCache"]) {
    assert.ok(present(report[key]),"missing "+key);
  }
  assert.equal(report.results.length,30*engines.length,"expected a full comparison");
  const summary = {};
  for (const engine of engines) {
    const cli = count(), edits = count();
    let verifiedFrames = 0;
    for (let i=1;i<=30;i++) {
      const id = String(i).padStart(2,"0");
      const label = engine+" "+id;
      const matches = report.results.filter(r=>r.engine===engine && r.id===id);
      assert.equal(matches.length,1,"missing or duplicate "+label);
      const [row] = matches;
      if (row.status!=="failed") assert.ok(!("failedStage" in row || "error" in row),label);
      if (row.status!=="pending") assert.ok(!("pending" in row),label);
      if (i<=10) {
        if (engine!=="kavio") {
          assert.ok(row.status==="unsupported" && present(row.reason),label);
        } else {
          assert.ok(present(row.prompt) && nonnegative(row.elapsedMs) && nonnegative(row.calls),label);
          if (row.status==="pending") assert.ok(id==="05" && present(row.pending),label);
          else if (row.status==="failed") assert.ok(present(row.error),label);
          else assert.ok(row.status==="passed" && id!=="05",label);
        }
        cli[row.status]++;
        continue;
      }

      const task = tasks[i-11];
      assert.deepEqual(row.ranges,task.ranges,label+" edit list changed");
      assert.equal(row.prompt,task.prompt,label);
      if (row.status==="passed") {
        assert.ok(present(report.versions[engine]) && nonnegative(row.renderMs),label);
        assert.equal(row.frames,task.ranges.reduce((n,r)=>n+r[2],0),label+" frame count");
        verifiedFrames += row.frames;
      } else if (row.status==="failed") {
        assert.ok(["render","native verification","delivery encode","delivery verification"].includes(row.failedStage)
          && present(row.error),label);
      } else {
        assert.ok(row.status==="unavailable" && present(row.reason),label);
      }
      edits[row.status]++;
    }
    summary[engine] = {cli,edits,verifiedFrames};
  }
  return summary;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const summary = checkComparison(JSON.parse(readFileSync(process.argv[2],"utf8")));
  console.log(JSON.stringify(summary,null,2));
  if (Object.values(summary).some(s=>s.cli.failed || s.edits.passed!==tasks.length)) process.exitCode = 1;
}
