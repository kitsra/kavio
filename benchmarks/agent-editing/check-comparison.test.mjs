import test from "node:test";
import assert from "node:assert/strict";
import { tasks } from "./cuts.mjs";
import { checkComparison } from "./check-comparison.mjs";

function full() {
  const versions = {kavio:"1",ffmpeg:"2",remotion:"3",hyperframes:"4"};
  const results = [];
  for (const engine of Object.keys(versions)) {
    for (let i=1;i<=10;i++) {
      const id = String(i).padStart(2,"0");
      if (engine!=="kavio") results.push({engine,id,status:"unsupported",reason:"CLI only"});
      else results.push({engine,id,prompt:"CLI "+id,elapsedMs:1,calls:1,
        ...i===5 ? {status:"pending",pending:"listening review"} : {status:"passed"}});
    }
    for (const task of tasks) results.push({...structuredClone(task),engine,status:"passed",
      renderMs:1,frames:task.ranges.reduce((n,r)=>n+r[2],0)});
  }
  return {version:3,versions,results,cpu:"fixture",platform:"test",arch:"test",node:"24",
    conditions:"synthetic",sharedChecks:"synthetic",baselineCache:"fresh"};
}

test("full comparison keeps CLI review, unsupported adapters and shared frames separate",()=>{
  const report = full();
  const summary = checkComparison(report);
  assert.equal(summary.kavio.cli.pending,1);
  assert.equal(summary.ffmpeg.cli.unsupported,10);
  for (const result of Object.values(summary)) {
    assert.equal(result.edits.passed,20);
    assert.equal(result.verifiedFrames,933);
  }
});

test("incomplete or relabeled comparisons cannot qualify",()=>{
  for (const mutate of [
    rows=>rows.pop(),
    rows=>rows[0]=rows[1],
    rows=>rows.find(r=>r.id==="05" && r.engine==="kavio").status="passed",
    rows=>rows.at(-1).ranges[0][1]++,
    rows=>rows.at(-1).frames--,
    rows=>rows.at(-1).failedStage="delivery verification",
    rows=>rows.at(-1).status="unsupported"
  ]) {
    const report = full();
    mutate(report.results);
    assert.throws(()=>checkComparison(report),assert.AssertionError);
  }
});

test("unavailable and failed rows retain separate counts and lose verified frames",()=>{
  const report = full();
  const [a,b] = report.results.filter(r=>r.engine==="remotion" && r.ranges);
  Object.assign(a,{status:"unavailable",reason:"Missing runtime"});
  Object.assign(b,{status:"failed",failedStage:"delivery verification",error:"wrong audio marker"});
  const result = checkComparison(report).remotion;
  assert.equal(result.edits.failed,1);
  assert.equal(result.edits.unavailable,1);
  assert.equal(result.verifiedFrames,933-a.frames-b.frames);
  delete b.failedStage;
  assert.throws(()=>checkComparison(report),assert.AssertionError);
});
