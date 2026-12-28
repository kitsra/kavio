import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import matrix from "./composition-rc9-matrix.json" with { type:"json" };
import { checkMatrix, requireQualification } from "./linux-composition-report.mjs";

const image = "sha256:" + "1".repeat(64);
const digest = "2".repeat(64);
test("release qualification refuses a moving image or portable inputs", () => {
  assert.throws(() => requireQualification("local:render", "renderer", digest), /immutable/);
  assert.throws(() => requireQualification(image), /renderer/);
  assert.throws(() => requireQualification(image, "renderer"), /digest/);
  requireQualification(image, "renderer", digest);
});

const reason = "Linux portable image has no native binary";
function events(portable=false,quick=false) {
  const tests = [];
  let passed=0, skipped=0;
  for (const [file,groups] of Object.entries(matrix)) {
    if (quick && file==="corpus.test.mjs") continue;
    for (const [name,children] of Object.entries(groups)) {
      const parent = {file,name,nesting:0};
      tests.push({type:"test:start",data:parent});
      for (const child of children) {
        const skip = portable && /(?:^| )cpu$/.test(child) ? reason : false;
        tests.push({type:"test:pass",data:{file:"backend.mjs",name:child,nesting:1,skip}});
        if (skip) skipped++;
        else passed++;
      }
      tests.push({type:"test:pass",data:parent});
      passed++;
    }
  }
  const counts = {tests:passed+skipped,passed,failed:0,skipped,cancelled:0,todo:0};
  tests.push({type:"test:summary",data:{success:true,counts}});
  return tests;
}
async function collect(input,mode="linux",quick=false) {
  const lines = [];
  for await (const line of checkMatrix(input,mode,quick)) lines.push(JSON.parse(line));
  assert.equal(lines.length,1);
  return lines[0];
}

test("complete Linux matrix requires every named case and reconciled counts",async()=>{
  const result = await collect(events());
  assert.equal(result.passed,90);
  assert.equal(result.skipped,0);
  assert.deepEqual(result.cpu,{"playback.test.mjs":2,"semantics.test.mjs":7});
  for (const key of ["skipped","todo","failed","cancelled","passed","tests"]) {
    const input=events();
    input.at(-1).data.counts[key]++;
    await assert.rejects(collect(input),/counts disagree/);
  }
  await assert.rejects(collect(events().slice(0,-1)),/summary/);
  await assert.rejects(collect(events().slice(2)),/Missing fixtures/);
});

test("repeated CPU checks and unrelated browser presets cannot mask missing coverage",async()=>{
  const input = events();
  const cpu = input.find(e=>e.data.name==="cpu");
  input.splice(input.indexOf(cpu),1);
  const next = input.findIndex(e=>e.data.name==="cpu");
  input.splice(next,0,cpu);
  await assert.rejects(collect(input),/duplicate fixture/);
  for (const name of ["valid-basic reels browser-overlay","visual-fixtures/fixed-frame poster browser-overlay",
    "native-renderer native-demo cpu","native-transitions transition-gallery cpu","ffmpeg-direct"]) {
    const changed = events();
    changed.find(e=>e.data.name===name).data.name="unrelated browser-overlay";
    await assert.rejects(collect(changed),/Unexpected/);
  }
});

test("renderer failures identify their parent fixture and drain the remaining events",async()=>{
  const input = events();
  input.find(e=>e.data.name==="cpu").type="test:fail";
  let drained = false;
  function* stream() { yield* input; drained=true; }
  await assert.rejects(collect(stream()),/playback.test.mjs .*decoded frames.* \/ cpu/);
  assert.ok(drained);
});

test("portable skips are restricted to the eleven CPU cases and never qualify for release",async()=>{
  const result = await collect(events(true),"portable");
  assert.deepEqual([result.mode,result.passed,result.skipped],["portable",79,11]);
  await assert.rejects(collect(events(true)),/skip state/);
  await assert.rejects(collect(events(),"portable"),/skip state/);
  const input = events(true);
  input.find(e=>e.data.skip).data.skip="different reason";
  await assert.rejects(collect(input,"portable"),assert.AssertionError);
  const switched = events(true);
  switched.find(e=>e.data.name==="browser-overlay").data.skip=reason;
  await assert.rejects(collect(switched,"portable"),/skip state/);
});

test("quick results exclude the corpus and cannot count as full qualification",async()=>{
  for (const portable of [false,true]) {
    const mode = portable ? "portable" : "linux";
    const result = await collect(events(portable,true),mode,true);
    assert.deepEqual([result.scope,result.tests,result.skipped,result.browser,result.poster,result.nativePresets],
      ["quick",66,portable?9:0,0,false,0]);
    await assert.rejects(collect(events(portable,true),mode),/Missing fixtures/);
  }
});

test("real Node reporter follows nested tests from a shared helper",t=>{
  const dir=mkdtempSync(join(tmpdir(),"kavio-reporter-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,"backend.mjs"),"export function run(t,name){return t.test(name,()=>{})}");
  for (const [file,groups] of Object.entries(matrix)) {
    writeFileSync(join(dir,file),`import test from "node:test";
      import {run} from "./backend.mjs";
      for (const [name,children] of Object.entries(${JSON.stringify(groups)})) {
        test(name,async t=>{
          for (const child of children) {
            await run(t,child);
            if (process.platform==="darwin" && /(?:^| )cpu$/.test(child)) {
              await run(t,child.replace(/cpu$/,"metal")+(child.startsWith("native-transitions ")?" rejects unsupported transitions":""));
            }
          }
        });
      }`);
  }
  const reporter=fileURLToPath(new URL("./linux-composition-report.mjs",import.meta.url));
  const env = {...process.env,KAVIO_MIGRATION_PORTABLE:"0",KAVIO_MIGRATION_QUICK:"0"};
  delete env.NODE_TEST_CONTEXT;
  const output=execFileSync(process.execPath,["--test","--test-reporter="+reporter,...Object.keys(matrix)],
    {cwd:dir,env,encoding:"utf8",timeout:30000});
  const result=JSON.parse(output);
  assert.equal(result.passed,process.platform==="darwin"?101:90);
  assert.equal(result.skipped,0);
});
