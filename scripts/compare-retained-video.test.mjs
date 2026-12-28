import {decodedVideoStats} from "./decoded-video-stats.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,writeFile,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

test("retained frame comparison locates a displaced picture and ignores repeated hashes", async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-retained-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const run=(...args)=>execFileSync("ffmpeg",["-nostdin","-v","error",...args],{encoding:"utf8"});
  const rows=[];
  for(const round of [0,1,2,3]) {
    const outputName="video-"+round+"-software.mp4";
    const file=join(dir,outputName);
    run("-f","lavfi","-i","color=black:s=64x64:r=10:d=0.4",
      ...([0,2].includes(round)?["-vf",`drawbox=color=white:t=fill:enable='eq(n,${round})'`]:[]),
      "-c:v","libx264","-crf","0","-y",file);
    const stats = decodedVideoStats(file);
    assert.deepEqual(stats, {decodedFrames:4,decodedHash:run("-i",file,"-map","0:v:0","-f","hash","-").trim()});
    rows.push({outputName,round,warmup:round===0,...stats});
  }
  await writeFile(join(dir,"results.json"),JSON.stringify({rows}));
  const report=join(dir,"report.json");
  execFileSync(process.execPath,[fileURLToPath(new URL("./compare-retained-video.mjs",import.meta.url)),dir,report]);
  const result=JSON.parse(await readFile(report,"utf8"));
  assert.equal(result.distinctHashes,2);
  assert.equal(result.comparisons.length,1);
  const [comparison]=result.comparisons;
  assert.equal(comparison.changed,1);
  assert.equal(comparison.first,2);
  assert.equal(comparison.last,2);
  assert.equal(comparison.worst.frame,2);
  assert.ok(comparison.approxPsnrDb>comparison.worst.psnrDb);
  const all=join(dir,"warmup.json");
  execFileSync(process.execPath,[fileURLToPath(new URL("./compare-retained-video.mjs",import.meta.url)),dir,all,"--include-warmup"]);
  const incl=JSON.parse(await readFile(all,"utf8"));
  assert.equal(incl.checked,4);
  assert.equal(incl.measured,3);
  assert.equal(incl.distinctHashes,3);
  assert.equal(incl.comparisons[1].first,0);
});

test("decoded statistics preserve gaps without injecting duplicate frames",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-vfr-stats-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,"gap.mp4");
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc2=s=64x64:r=10:d=1",
    "-vf","select='not(between(n,2,6))'","-fps_mode","vfr","-c:v","libx264",file]);
  assert.equal(decodedVideoStats(file).decodedFrames,5);
});

test("distinct retention keeps one artifact per decoded hash without overwriting prior runs",async t=>{
  const {retainDistinctVideo}=await import("./retained-output.mjs");
  const {readdir}=await import("node:fs/promises");
  const dir=await mkdtemp(join(tmpdir(),"kavio-distinct-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const rows=[];
  for(const [round,decodedHash] of ["same","same","other","same"].entries()){
    const row={round,decodedHash,native:{videoDecoder:"software-prefetch"}};
    await writeFile(join(dir,"video.mp4"),String(round));
    row.outputName=await retainDistinctVideo(dir,rows,row);
    rows.push(row);
  }
  assert.equal(rows[3].outputName,rows[0].outputName);
  assert.deepEqual((await readdir(dir)).sort(),[rows[0].outputName,rows[2].outputName]);
  await writeFile(join(dir,"video.mp4"),"new");
  await assert.rejects(retainDistinctVideo(dir,[],rows[0]),{code:"EEXIST"});
  assert.equal(await readFile(join(dir,rows[0].outputName),"utf8"),"0");
  assert.equal(await readFile(join(dir,"video.mp4"),"utf8"),"new");
});
