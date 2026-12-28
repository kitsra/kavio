// Isolate H.264 hardware decode and BGRA-to-RGBA conversion from the encoder.
import {spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {resolve} from "node:path";
import {cpus} from "node:os";
import assert from "node:assert/strict";
import {beginIsolationCheck} from "./benchmark-isolation.mjs";
import {fileSha256} from "./media-regression.mjs";

const [input,baseline,candidate]=process.argv.slice(2);
assert.ok(input && baseline && candidate,"Supply a 1080p30 two-second file and two VT helper binaries");
const args=["--input",resolve(input),"--width","1920","--height","1080","--fps","30"];
async function read(binary,hash) {
  const start=performance.now();
  const child=spawn(resolve(binary),args,{stdio:["ignore",hash?"pipe":"ignore","pipe"]});
  let stats="";
  child.stderr.setEncoding("utf8").on("data",chunk=>stats+=chunk);
  const digest=hash && createHash("sha256");
  if(hash) child.stdout.on("data",chunk=>digest.update(chunk));
  await new Promise((ok,fail)=>{
    child.on("error",fail);
    child.on("close",status=>status===0?ok():fail(new Error(stats)));
  });
  const ms=performance.now()-start;
  const report=JSON.parse(stats.trim().split("\n").at(-1));
  assert.equal(report.hardware,true);
  assert.equal(report.frames,60);
  return hash?digest.digest("hex"):ms;
}
const profiles={baseline,candidate};
const records={};
for(const [name,binary] of Object.entries(profiles)) {
  records[name]={sha256:await fileSha256(binary),rgba:await read(binary,true),samples:[]};
}
assert.equal(records.baseline.rgba,records.candidate.rgba,"Raw helper RGBA mismatch");
const stop=await beginIsolationCheck();
for(let i=0;i<6;i++) {
  for(const name of i%2?["candidate","baseline"]:["baseline","candidate"]) {
    const ms=await read(profiles[name],false);
    if(i===0) records[name].warmupMs=ms;
    else records[name].samples.push(ms);
  }
}
assert.deepEqual(stop(),[],"Retry without competing jobs");
const median=a=>a.sort((a,b)=>a-b)[2];
for(const [name,row] of Object.entries(records)) {
  assert.equal(await fileSha256(profiles[name]),row.sha256);
  row.medianMs=median([...row.samples]);
  row.madMs=median(row.samples.map(t=>Math.abs(t-row.medianMs)));
}
console.log(JSON.stringify({cpu:cpus()[0].model,source:await fileSha256(input),records},null,2));
