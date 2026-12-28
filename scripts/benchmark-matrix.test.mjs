import test from "node:test";
import assert from "node:assert/strict";
import {mediaMatrix,verifySample} from "./benchmark-matrix.mjs";

test("media grid requires explicit execution and distinct matched fixtures", () => {
  const {jobs,run} = mediaMatrix([]);
  assert.equal(run,false);
  assert.equal(jobs.length,54);
  assert.equal(new Set(jobs.map(job=>job.key)).size,54);
  for (const job of jobs) {
    assert.ok(job.args.includes("--check-isolation") && job.args.includes("--matched-input"));
    assert.equal(job.args.includes("--pip"),job.pip);
    assert.ok([120,600,1800].includes(job.seconds));
  }
  const plan=mediaMatrix(["--seconds=1","--height=720","--fps=24,60","--profile=pip","--decoder=videotoolbox","--run"]);
  assert.ok(plan.run);
  assert.deepEqual(plan.jobs.map(job=>job.key),["720p24-1s-pip-software-matched-videotoolbox","720p60-1s-pip-software-matched-videotoolbox"]);
  for (const option of ["--seconds=0","--fps=24,24","--height=800","--decoder=wrong","--profile=none","--typo"]) {
    assert.throws(()=>mediaMatrix([option]));
  }
});

test("incomplete or mismatched samples cannot enter a matrix report", () => {
  const job=mediaMatrix([]).jobs[0], digest="a".repeat(64);
  const summary={...job,fixtureSha256:digest,isolated:true,synthetic:true,matched:true,median:2,mad:1,
    cpu:"local",ffmpeg:"local",sampleResources:false,sampleGpu:false};
  const rows=[7,1,3,2].map((wall,round)=>({wall,round,warmup:round===0,decodedHash:"SHA256="+digest,
    native:{videoDecoder:"software",compositor:"cpu"},decodedFrames:job.seconds*job.fps,startDeltaMs:0,durationDriftMs:0}));
  const result={summary,rows,nativeBinarySha256:digest};
  assert.equal(verifySample(job,result).samples,3);
  assert.throws(()=>verifySample({...job,bframes:true}, result), /B-frame fixture/);
  assert.throws(()=>verifySample(job,result,"b".repeat(64)));
  assert.throws(()=>verifySample(job,{...result,rows:rows.slice(1)}));
  assert.throws(()=>verifySample(job,{...result,summary:{...summary,isolated:false}}));
  rows[2].durationDriftMs=80;
  assert.throws(()=>verifySample(job,result));
});

test("resource profiles preserve unavailable counters and report cold picture mismatches",()=>{
  const job=mediaMatrix(["--sample-resources","--sample-gpu"]).jobs[0];
  assert.ok(job.args.includes("--sample-resources") && job.args.includes("--sample-gpu"));
  const digest="a".repeat(64);
  const summary={...job,fixtureSha256:digest,isolated:true,synthetic:true,matched:true,median:2,mad:1,cpu:"local",ffmpeg:"local"};
  const rows=[7,1,3,2].map((wall,round)=>({wall,round,warmup:round===0,decodedHash:"SHA256="+(round?digest:"b".repeat(64)),
    native:{videoDecoder:"software",compositor:"cpu",firstFrameMs:wall*10},decodedFrames:job.seconds*job.fps,
    startDeltaMs:-wall,durationDriftMs:0,bytes:wall*512,sampledPeakRssKiB:wall*64,
    gpu:{meanPercent:round===2?null:50}}));
  const result={summary,rows,nativeBinarySha256:digest};
  const {metrics,fidelity}=verifySample(job,result);
  assert.deepEqual(metrics.firstFrameMs,{median:20,mad:10});
  assert.deepEqual(metrics.peakRssKiB,{median:128,mad:64});
  assert.equal(metrics.systemGpuPercent,null);
  assert.equal(metrics.maxStartDeltaMs,3);
  assert.ok(fidelity.review);
  assert.throws(()=>verifySample(mediaMatrix([]).jobs[0],result),/sampleResources/);
});

test("reverse matrix separates files, verifies direction and refuses prefetch without a forward layer",()=>{
  const flags=["--height=1080","--fps=30","--seconds=2","--reverse","--profile=single"];
  const [job]=mediaMatrix(flags).jobs;
  assert.ok(job.args.includes("--reverse"));
  assert.equal(job.key,"1080p30-2s-single-reverse-software-matched-software");
  assert.throws(()=>mediaMatrix([...flags,"--decoder=software-prefetch"]),/forward inset/);
  const digest="a".repeat(64);
  const result={summary:{...job,reverse:false,isolated:true,synthetic:true,matched:true},nativeBinarySha256:digest};
  assert.throws(()=>verifySample(job,result),/direction/);
  const [hardware]=mediaMatrix([...flags,"--decoder=videotoolbox"]).jobs;
  assert.throws(()=>verifySample(hardware,{...result,summary:{...result.summary,...hardware}}),/decoder identity/);
});

test("reordered fixtures have independent keys and propagate to the serial runner", () => {
  const options=["--fps=30","--height=1080","--seconds=2","--reverse","--decoder=videotoolbox"];
  const defaults=mediaMatrix(options).jobs;
  const reordered=mediaMatrix([...options,"--bframes"]).jobs;
  assert.equal(reordered.length,2);
  for (const [i, job] of reordered.entries()) {
    assert.equal(job.bframes,true);
    assert.ok(job.args.includes("--bframes"));
    assert.equal(job.key,defaults[i].key.replace("-reverse-","-reverse-bframes-"));
  }
});

test("matrix distinguishes RGB, YUV and decoded-only runs including cold-start drift",()=>{
  const flags=["--height=720","--fps=24","--seconds=1","--profile=single","--bframes"];
  const [job]=mediaMatrix([...flags,"--hash-yuv"]).jobs;
  const [rgb]=mediaMatrix([...flags,"--hash-native"]).jobs;
  assert.ok(job.hashNative && job.hashYuv && job.args.includes("--hash-yuv"));
  assert.ok(rgb.hashNative && !rgb.hashYuv && rgb.args.includes("--hash-native"));
  const digest="0".repeat(64);
  const summary={...job,fixtureSha256:digest,isolated:true,synthetic:true,matched:true,median:2,mad:1,cpu:"local",ffmpeg:"local"};
  const rows=[7,1,3,2].map((wall,round)=>({
    wall,round,warmup:round===0,decodedHash:"SHA256="+digest,decodedFrames:24,startDeltaMs:0,durationDriftMs:0,
    native:{videoDecoder:"software",compositor:"cpu"},nativeRgbSha256:digest,nativeRgbBytes:1280*720*3*24,
    yuvFrames:24,yuvFrameHashesSha256:round?digest:"1".repeat(64)
  }));
  const result={summary,rows,nativeBinarySha256:digest};
  assert.equal(verifySample(job,result).fidelity.firstDifference,"planar-yuv");
  assert.throws(()=>verifySample(rgb,result),/YUV observation/);
  assert.throws(()=>verifySample(mediaMatrix(flags).jobs[0],result),/RGB observation/);
  rows[2].yuvFrames--;
  assert.throws(()=>verifySample(job,result));
});

test("repeat benchmarks separate loop intervals, directional windows and prefetch profiles",()=>{
  const flags=["--height=1080","--fps=30","--seconds=2","--profile=single","--reverse","--bframes"];
  const [job]=mediaMatrix([...flags,"--loop-frames=10"]).jobs;
  assert.equal(job.key,"1080p30-2s-single-reverse-bframes-loop10-software-matched-software");
  assert.ok(job.args.includes("--loop-frames=10"));
  for (const n of ["-1","0","0.1","60","no"]) assert.throws(()=>mediaMatrix([...flags,"--loop-frames="+n]));
  assert.throws(()=>mediaMatrix(["--loop-frames=10","--decoder=software-prefetch"]),/forward inset/);
});
