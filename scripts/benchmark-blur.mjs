// Compare CPU builds, or compare the current CPU and Metal with --metal. Include native startup, compositing and draining RGB24.
// No codec or browser is involved. Both binaries must support protocol 2.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
const metal = process.argv.includes("--metal");
const candidate = process.env.KAVIO_NATIVE_BINARY ?? resolve("native/target/release/kavio-native");
const baseline = metal ? candidate : process.env.KAVIO_BASELINE_BINARY;
assert.ok(baseline, "Provide KAVIO_BASELINE_BINARY for the reference build");
const binaries = metal ? {cpu:baseline, metal:candidate} : {baseline, candidate};
const digest = data => createHash("sha256").update(data).digest("hex");
const directory = await mkdtemp(join(tmpdir(),"kavio-blur-"));
const path = join(directory,"scene.json");
const frames = 12, width = 1920, height = 1080;
const scene = {protocol:2,width,height,frames,background:[23,29,39,255],layers:[{
  id:"panel",width:1600,height:840,anchor:[0,0],start:0,end:frames,
  content:{kind:"rect",color:[230,111,51,196]},
  states:Array.from({length:frames},(_,frame)=>({frame,x:110+frame*6,y:110,scale:1,rotation:0,
    opacity:1,effects:{blur:4+frame*2}}))
}]};
const report = {cpu:cpus()[0].model,frames,width,height,scene:digest(JSON.stringify(scene)),binaries:{},samples:[],summary:{}};
async function run(name,round) {
  const hash = createHash("sha256");
  let bytes = 0, firstFrameMs;
  const capture = metal && round===0 ? [] : undefined;
  const start = performance.now();
  const child = spawn(binaries[name],["--scene",path,"--ffmpeg","ffmpeg",...(metal?["--compositor",name]:[])],{stdio:["ignore","pipe","pipe"]});
  let error="";
  child.stderr.on("data",chunk=>{error=(error+chunk).slice(-4096);});
  child.stdout.on("data",chunk=>{bytes+=chunk.length;
    if (bytes>=width*height*3) firstFrameMs ??= performance.now()-start;
    capture?.push(chunk);
    hash.update(chunk);});
  const code = await new Promise((ok,fail)=>child.once("error",fail).once("close",ok));
  const ms = performance.now()-start;
  assert.equal(code,0,error);
  assert.equal(bytes,frames*width*height*3);
  const sha256 = hash.digest("hex");
  if (metal) assert.equal(JSON.parse(error.trim().split("\n").at(-1)).compositor,name);
  const reference=report.samples.find(sample=>!metal || sample.name===name);
  if (reference) assert.equal(sha256,reference.sha256);
  if (capture) await writeFile(join(directory,name+".rgb"),Buffer.concat(capture));
  report.samples.push({name,round,warmup:round===0,ms,firstFrameMs,sha256});
}
try {
  await writeFile(path,JSON.stringify(scene));
  for (const [name,file] of Object.entries(binaries)) report.binaries[name]=digest(await readFile(file));
  if (metal) {
    for(const file of ["kavio-metal","composite.metal"])
      report.binaries[file]=digest(await readFile(join(dirname(candidate),file)));
  }
  for(let round=0;round<=5;round++) {
    for(const name of round%2 ? Object.keys(binaries).reverse() : Object.keys(binaries)) await run(name,round);
  }
  const median = list=>[...list].sort((a,b)=>a-b)[2];
  for (const name of Object.keys(binaries)) {
    const times=report.samples.filter(s=>s.name===name&&!s.warmup).map(s=>s.ms);
    const ms=median(times);
    report.summary[name]={medianMs:ms,madMs:median(times.map(t=>Math.abs(t-ms))),fps:frames*1000/ms};
  }
  if (metal) {
    const [a,b]=await Promise.all(["cpu","metal"].map(name=>readFile(join(directory,name+".rgb"))));
    let total=0,squared=0,peak=0;
    for(let i=0;i<a.length;i++){
      const delta=Math.abs(a[i]-b[i]);
      total+=delta; squared+=delta*delta; peak=Math.max(peak,delta);
    }
    report.rawRgb={mean:total/a.length,peak,psnrDb:squared?10*Math.log10(255**2*a.length/squared):"infinite"};
    assert.ok(report.rawRgb.mean<=2.5 && peak<=14,JSON.stringify(report.rawRgb));
  }
  console.log(JSON.stringify(report,null,2));
} finally { await rm(directory,{force:true,recursive:true}); }
