// Serial driver for benchmark-video. Never start the long-form grid by default.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdir, readFile, rename, writeFile} from "node:fs/promises";
import {join, resolve} from "node:path";
import {parseArgs} from "node:util";
import {fileURLToPath, pathToFileURL} from "node:url";
import {mediaRegression} from "./media-regression.mjs";

export function mediaMatrix(argv) {
  const {values} = parseArgs({args:argv, options:{
    "loop-frames":{type:"string"},
    "hash-native":{type:"boolean"}, "hash-yuv":{type:"boolean"},
    "sample-resources":{type:"boolean"}, "sample-gpu":{type:"boolean"}, reverse:{type:"boolean"}, bframes:{type:"boolean"},
    height:{type:"string"}, fps:{type:"string"}, seconds:{type:"string"},
    profile:{type:"string", default:"both"}, encoder:{type:"string", default:"software"},
    decoder:{type:"string", default:"software"}, run:{type:"boolean"}, baseline:{type:"string"}
  }});
  function subset(key, allowed, defaults = allowed) {
    if (values[key] === undefined) return defaults;
    const items = values[key].split(",").map(Number);
    assert.ok(items.every(n => allowed.includes(n)) && new Set(items).size === items.length, "Invalid "+key);
    return items;
  }
  const {profile,encoder,decoder} = values;
  assert.ok(["both","single","pip"].includes(profile),"Invalid profile");
  assert.ok(["software","videotoolbox"].includes(encoder),"Invalid encoder");
  assert.ok(["software","videotoolbox","software-prefetch"].includes(decoder),"Invalid decoder");
  const sampleResources=!!values["sample-resources"], sampleGpu=!!values["sample-gpu"];
  const reverse=!!values.reverse, bframes=!!values.bframes;
  const hashYuv=!!values["hash-yuv"], hashNative=hashYuv || !!values["hash-native"];
  assert.ok(!reverse || decoder!=="software-prefetch" || profile==="pip","Reverse prefetch requires a forward inset");
  const loopFrames=Number(values["loop-frames"] ?? 0);
  if (values["loop-frames"]!==undefined) {
    assert.ok(Number.isSafeInteger(loopFrames) && loopFrames > 0, "Invalid loop interval");
    assert.ok(decoder!=="software-prefetch" || profile==="pip","Loop prefetch requires a forward inset");
  }
  const jobs = [];
  for (const height of subset("height",[720,1080,2160]))
    for (const fps of subset("fps",[24,30,60]))
      for (const seconds of subset("seconds",[1,2,120,600,1800],[120,600,1800]))
        for (const kind of profile === "both" ? ["single","pip"] : [profile]) {
          assert.ok(loopFrames < seconds*fps,"The loop interval must be shorter than each export");
          const key = height+"p"+fps+"-"+seconds+"s-"+kind+(reverse?"-reverse":"")+(bframes?"-bframes":"")+(loopFrames?"-loop"+loopFrames:"")+"-"+encoder+"-matched-"+decoder;
          const args = ["--check-isolation","--matched-input","--height="+height,"--fps="+fps,
            "--seconds="+seconds,"--encoder="+encoder,"--decoder="+decoder,...(kind==="pip"?["--pip"]:[])];
          if (reverse) args.push("--reverse");
          if (bframes) args.push("--bframes");
          if (loopFrames) args.push("--loop-frames="+loopFrames);
          if (hashNative) args.push(hashYuv ? "--hash-yuv" : "--hash-native");
          if (sampleResources) args.push("--sample-resources");
          if (sampleGpu) args.push("--sample-gpu");
          jobs.push({key, args, reverse, bframes, loopFrames, hashNative, hashYuv, sampleResources, sampleGpu, height, fps, seconds, pip:kind==="pip", encoder, decoder});
        }
  return {jobs, run:!!values.run, baseline:values.baseline};
}

export function verifySample(job, result, sha256) {
  const {summary,rows,nativeBinarySha256} = result;
  assert.match(nativeBinarySha256,/^[a-f0-9]{64}$/);
  if (sha256) assert.equal(nativeBinarySha256,sha256,"Renderer changed between jobs");
  for (const key of ["height","fps","seconds","pip","encoder","decoder","sampleResources","sampleGpu"]) assert.equal(summary[key],job[key],key);
  assert.ok(summary.isolated && summary.synthetic && summary.matched);
  assert.equal(!!summary.reverse,!!job.reverse,"Unexpected playback direction");
  assert.equal(!!summary.bframes,!!job.bframes,"Unexpected B-frame fixture");
  assert.equal(summary.loopFrames??0,job.loopFrames??0,"Unexpected video loop interval");
  assert.equal(!!summary.hashNative,!!job.hashNative,"Unexpected native RGB observation");
  assert.equal(!!summary.hashYuv,!!job.hashYuv,"Unexpected YUV observation");
  if (job.decoder==="videotoolbox") {
    assert.ok(["kavio-vt-decode","kavio-vt-async"].includes(summary.decoderHelper),"Missing standalone decoder identity");
    assert.match(result.decoderHelperSha256,/^[a-f0-9]{64}$/);
  }
  for (const row of rows) assert.match(row.decodedHash,/^SHA256=[a-f0-9]{64}$/);
  assert.deepEqual(rows.map(row=>[row.round,row.warmup]),[[0,true],[1,false],[2,false],[3,false]]);
  // Reuse the same decode, timing and A/V checks as cross-release comparisons.
  const {current:stats,fidelity} = mediaRegression(result,result);
  assert.equal(stats.medianSeconds,summary.median);
  assert.equal(stats.madSeconds,summary.mad);
  const measured=rows.filter(row=>!row.warmup);
  // Do not fill missing device samples with zeros or combine runs from
  // different sampling modes. Capture and encode overlap in the native pipe.
  function distribution(read) {
    const values=measured.map(read);
    if (!values.every(Number.isFinite)) return null;
    const median=values.sort((a,b)=>a-b)[1];
    return {median,mad:values.map(v=>Math.abs(v-median)).sort((a,b)=>a-b)[1]};
  }
  return {...stats,fidelity,metrics:{
    firstFrameMs:distribution(row=>row.native.firstFrameMs),
    captureMs:distribution(row=>row.timings?.captureMs),
    encodeMs:distribution(row=>row.timings?.encodeMs),
    outputBytes:distribution(row=>row.bytes),
    videoBitrate:distribution(row=>row.videoBitrate),
    peakRssKiB:distribution(row=>row.sampledPeakRssKiB),
    meanCpuPercent:distribution(row=>row.sampledMeanCpuPercent),
    systemGpuPercent:distribution(row=>row.gpu?.meanPercent),
    maxStartDeltaMs:Math.max(...measured.map(row=>Math.abs(row.startDeltaMs))),
    maxDurationDriftMs:Math.max(...measured.map(row=>Math.abs(row.durationDriftMs)))
  }};
}

async function main() {
  const {jobs,run,baseline} = mediaMatrix(process.argv.slice(2));
  if (!run) return console.log(JSON.stringify({jobs},null,2));
  const root = resolve(process.env.KAVIO_BENCHMARK_OUT ?? ".cache/media-matrix");
  const read = async file => JSON.parse(await readFile(file,"utf8"));
  const file = (dir,job) => join(dir,job.key,"results.json");
  if (baseline) {
    assert.notEqual(resolve(baseline),root);
    for (const job of jobs) verifySample(job,await read(file(baseline,job)));
  }
  // Start a fresh run directory. A previous report can never count as a new measurement.
  await mkdir(resolve(root,".."),{recursive:true});
  await mkdir(root);
  const completed = [];
  const runner = fileURLToPath(new URL("./benchmark-video.mjs",import.meta.url));
  for (const job of jobs) {
    console.error("Running",job.key);
    const child = spawnSync(process.execPath,[runner,...job.args],{
      env:{...process.env,KAVIO_BENCHMARK_OUT:root,KAVIO_SOFTWARE_PREFETCH:"0"},stdio:"inherit"
    });
    if (child.error) throw child.error;
    assert.equal(child.status,0,"Benchmark failed for "+job.key);
    const data = await read(file(root,job));
    const stats = verifySample(job,data,completed[0]?.nativeBinarySha256);
    if (completed.length) assert.equal(completed[0].decoderHelperSha256,data.decoderHelperSha256,"Decoder helper changed between jobs");
    const regression = baseline ? mediaRegression(await read(file(baseline,job)),data) : undefined;
    completed.push({key:job.key,nativeBinarySha256:data.nativeBinarySha256,decoderHelperSha256:data.decoderHelperSha256,stats,regression});
    await writeFile(join(root,"matrix.tmp"),JSON.stringify({planned:jobs.length,completed},null,2)+"\n");
    await rename(join(root,"matrix.tmp"),join(root,"matrix.json"));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
