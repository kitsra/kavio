// Compare serial 30 fps runs produced by benchmark-zero-copy.mjs.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";

function describe(values) {
  const median = xs => [...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)];
  const center=median(values);
  return {median:center,mad:median(values.map(v=>Math.abs(v-center)))};
}

function summarize(report,mode) {
  assert.equal(report.isolated,true,"Run the transport benchmark with --check-isolation");
  assert.equal(report.decodedAudioMatches,true,"Decoded audio mismatch");
  assert.match(report.binaryHashes[mode],/^[a-f0-9]{64}$/);
  if(mode!=="zeroCopy") {
    const ssim=report.meanFrameSSIM[mode];
    assert.ok(Number.isFinite(ssim)&&ssim>=0&&ssim<=1,"Invalid frame SSIM");
  }
  const rows=report.samples.filter(s=>s.mode===mode);
  const measured=rows.filter(s=>s.pass>=0);
  assert.ok(measured.length>=3&&measured.length%2===1,"Require at least three measured runs and an odd sample count");
  assert.deepEqual(rows.map(s=>s.pass),Array.from({length:measured.length+1},(_,i)=>i-1),
    "Expected one warmup followed by consecutive passes");
  for (const row of rows) {
    assert.equal(row.decodedFrames,report.frames,"Incomplete video");
    assert.ok(Number.isFinite(row.elapsed)&&row.elapsed>0,"Invalid wall time");
    for(const delta of [row.startDeltaMs,row.durationDriftMs]) {
      assert.ok(Number.isFinite(delta)&&Math.abs(delta)<=1000/30,"A/V timing differs by more than one frame");
    }
  }
  const stats={seconds:describe(measured.map(s=>s.elapsed))};
  for(const key of ["firstFrameMs","gpuMs","outputBytes","bitrate"]) {
    if(measured.every(s=>s[key]==null)) continue;
    assert.ok(measured.every(s=>Number.isFinite(s[key])&&s[key]>=0),"Invalid or partial "+key);
    stats[key]=describe(measured.map(s=>s[key]));
  }
  return stats;
}

export function compareVideoTransports(previous,current) {
  assert.ok(Array.isArray(previous)&&previous.length>0&&Array.isArray(current));
  assert.equal(previous.length,current.length,"Different case count");
  return previous.flatMap((before,i)=>{
    const after=current[i];
    for(const key of ["cpu","input","width","height","frames","outputCodec","fixtureSha256","crop"]) {
      assert.ok(after[key]!==undefined,"Missing "+key);
      assert.deepEqual(before[key],after[key],"Incompatible "+key);
    }
    assert.match(after.fixtureSha256,/^[a-f0-9]{64}$/);
    const modes=report=>[...new Set(report.samples.map(row=>row.mode))].sort();
    const names=modes(before);
    assert.ok(names.includes("zeroCopy")&&names.length>=2,"Missing comparison mode");
    assert.deepEqual(names,modes(after),"Different transports");
    return names.map(mode=>{
      const baseline=summarize(before,mode),candidate=summarize(after,mode);
      const ratio=candidate.seconds.median/baseline.seconds.median;
      return {fixtureSha256:after.fixtureSha256,width:after.width,height:after.height,mode,
        baseline,candidate,regressionPercent:100*(ratio-1),investigate:ratio>1.05};
    });
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  assert.equal(process.argv.length,4,"Pass the previous and current transport JSON reports");
  const reports=await Promise.all(process.argv.slice(2).map(async path=>JSON.parse(await readFile(path,"utf8"))));
  console.log(JSON.stringify(compareVideoTransports(...reports),null,2));
}
