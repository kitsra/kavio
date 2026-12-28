import test from "node:test";
import assert from "node:assert/strict";
import {sampleResources,treeUsage} from "./benchmark-resources.mjs";

test("resource sampling counts out-of-order descendants and excludes the sampler and unrelated jobs",()=>{
  const snapshot = [
    " 8 7 125 64.5 ffmpeg", " 7 6 300 122.5 /tmp/kavio-native",
    " 9 2 3000 92.4 /other/node", " 6 1 800 6.0 node",
    " 10 6 200 70 /bin/ps", " invalid row"
  ].join("\n");
  assert.deepEqual(treeUsage(snapshot,6),{rssKiB:1225,cpu:193});
  assert.throws(()=>treeUsage(snapshot,4),/Missing benchmark process/);
  assert.deepEqual(sampleResources(false)(),{});
  assert.deepEqual(sampleResources(true)(),{samples:0,failedSamples:0,sampledPeakRssKiB:null,sampledMeanCpuPercent:null});
});

import {gpuDeviceUsage,sampleGpu} from "./benchmark-resources.mjs";
import {setTimeout as delay} from "node:timers/promises";

test("GPU usage reports the busiest device and never treats missing counters as idle",async()=>{
  const stats = value => `  "PerformanceStatistics" = {"Tiler Utilization %"=88,"Device Utilization %"=${value},"Renderer Utilization %"=8}`;
  assert.equal(gpuDeviceUsage(stats(0)),0);
  assert.equal(gpuDeviceUsage([stats(47.5),stats(22)].join("\n")),47.5);
  assert.equal(gpuDeviceUsage(stats(101)),null);
  assert.equal(gpuDeviceUsage('"Other" = {"Device Utilization %"=1}'),null);
  assert.deepEqual(sampleGpu(false)(),{});
  const stop = sampleGpu(true,()=>null,1);
  const known = sampleGpu(true,()=>37,1);
  await delay(15);
  const data = stop().gpu;
  assert.ok(data.missing>0);
  assert.equal(data.meanPercent,null);
  assert.equal(data.peakPercent,null);
  assert.equal(known().gpu.meanPercent,37);
});

test("RSS breakdown identifies the copied native binary, direct and nested FFmpeg without logging paths",()=>{
  const snapshot=[
    " 8 7 125 64.5 /usr/local/bin/ffmpeg", " 7 6 300 122.5 /local scratch/current-native",
    " 9 2 3000 92.4 /other/node", " 6 1 800 6.0 node",
    " 10 6 200 70 /bin/ps", "11 6 100 8.0 ffmpeg", "12 6 42 0 ffprobe",
    "13 7 24 10 ffmpeg"
  ].join("\n");
  const sample=treeUsage(snapshot,6,"/local scratch/current-native");
  assert.deepEqual(sample.byRole,{runner:800,native:300,ffmpegChild:100,ffmpegNested:149,other:42});
  assert.equal(Object.values(sample.byRole).reduce((a,b)=>a+b),sample.rssKiB);
  assert.ok(!JSON.stringify(sample).includes("scratch"));
});

test("async resource probes never overlap or record readings after stop",async()=>{
  let finish, started, calls=0;
  const ready=new Promise(resolve=>{started=resolve;});
  let signal;
  const stop=sampleResources(true,"kavio-native", abort=>{
    signal=abort;
    calls++;
    started();
    return new Promise(resolve=>{finish=resolve;});
  },1);
  // Keep the process alive for the sampler's unref'ed interval.
  const timeout=setTimeout(()=>started(),1000);
  await ready;
  clearTimeout(timeout);
  await delay(12);
  const reading=stop();
  assert.equal(signal.aborted,true);
  assert.equal(calls,1);
  assert.equal(reading.samples,0);
  assert.ok(reading.failedSamples>=1);
  finish(`${process.pid} 1 800 6.0 node`);
  await delay(5);
  assert.deepEqual(stop(),reading);
});

test("async process and GPU readings distinguish unavailable data from zero",async()=>{
  const processStop=sampleResources(true,"kavio-native",async()=>[
    `${process.pid} 1 800 6.0 node`,`9000001 ${process.pid} 300 44.0 kavio-native`,
    `9000002 ${process.pid} 999 52.0 /usr/sbin/ioreg`
  ].join("\n"),1);
  const gpuStop=sampleGpu(true,async()=>0,1);
  const badStop=sampleGpu(true,async()=>{throw new Error("unavailable");},1);
  await delay(20);
  const reading=processStop(), gpu=gpuStop().gpu, bad=badStop().gpu;
  assert.ok(reading.samples>0);
  assert.equal(reading.sampledPeakRssKiB,1100);
  assert.equal(reading.sampledMeanCpuPercent,50);
  assert.equal(gpu.meanPercent,0);
  assert.equal(bad.meanPercent,null);
  assert.ok(bad.missing>0);
});
