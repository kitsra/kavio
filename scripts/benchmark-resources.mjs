// Optional process-tree sampling. Peak RSS double-counts shared mappings and
// may miss short-lived spikes. ps reports CPU percent per logical core.
import {basename} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";

const execute = promisify(execFile);

// A synchronous ps/ioreg call blocks the Node stream carrying RGB frames
// to the encoder. Keep only one request per counter in flight, and cancel
// it when the timed render ends so late samples cannot affect the next job.
function samplePeriodically(read, record, missing, intervalMs) {
  const controller = new AbortController();
  const {signal} = controller;
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) { missing(); return; }
    busy = true;
    try {
      const value = await read(signal);
      if (!signal.aborted) record(value);
    } catch {
      if (!signal.aborted) missing();
    } finally { busy = false; }
  }, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    if (!signal.aborted && busy) missing();
    controller.abort();
  };
}

async function processSnapshot(signal) {
  const {stdout}=await execute("ps",["-axo","pid=,ppid=,rss=,%cpu=,comm="],{
    signal,timeout:1500,encoding:"utf8",maxBuffer:16*1024*1024,env:{...process.env,LC_ALL:"C"}
  });
  return stdout;
}

export function treeUsage(snapshot, root = process.pid, nativeBinary) {
  const processes = snapshot.trim().split("\n").flatMap(line => {
    const [,pid,parent,rss,cpu,command] = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([0-9.]+)\s+(.+)$/) ?? [];
    if (!command || command === "ps" || command.endsWith("/ps") || command === "ioreg" || command.endsWith("/ioreg")) return [];
    const row = [pid,parent,rss,cpu].map(Number);
    return row.every(Number.isFinite) ? [[...row,basename(command)]] : [];
  });
  const owned = new Set([root]);
  for (let size = 0; size !== owned.size;) {
    size = owned.size;
    for (const [pid,parent] of processes) if (owned.has(parent)) owned.add(pid);
  }
  if (!processes.some(([pid])=>pid===root)) throw new Error("Missing benchmark process in ps snapshot.");
  let rssKiB = 0, cpu = 0;
  const byRole = {runner:0,native:0,ffmpegChild:0,ffmpegNested:0,other:0};
  const binaryName = nativeBinary && basename(nativeBinary);
  for (const [pid,parent,rss,percent,command] of processes) if (owned.has(pid)) {
    const role = pid === root ? "runner" : command === binaryName ? "native" :
      command === "ffmpeg" ? (parent === root ? "ffmpegChild" : "ffmpegNested") : "other";
    byRole[role] += rss;
    rssKiB += rss;
    cpu += percent;
  }
  return {rssKiB,cpu,...(binaryName && {byRole})};
}

export function sampleResources(enabled, nativeBinary, read = processSnapshot, intervalMs = 500) {
  if (!enabled) return () => ({});
  let samples = 0, peak = 0, cpuTotal = 0, failed = 0, atPeak;
  const rolePeaks = {};
  const stop = samplePeriodically(read, snapshot => {
    const sample = treeUsage(snapshot,process.pid,nativeBinary);
    if (sample.byRole) {
      if (sample.rssKiB > peak) atPeak = sample.byRole;
      for (const [role, rss] of Object.entries(sample.byRole))
        rolePeaks[role] = Math.max(rolePeaks[role] ?? 0, rss);
    }
    peak = Math.max(peak,sample.rssKiB);
    cpuTotal += sample.cpu;
    samples++;
  }, () => failed++, intervalMs);
  return () => {
    stop();
    return {samples, failedSamples:failed,
      ...(atPeak && {rssAtPeakKiB:atPeak, independentRolePeaksKiB:rolePeaks}),
      sampledPeakRssKiB:samples ? peak : null,
      sampledMeanCpuPercent:samples ? cpuTotal/samples : null};
  };
}

// Apple's IOAccelerator counter is device-wide. On multi-GPU systems the
// busiest device is reported per tick, never a sum or per-process estimate.
export function gpuDeviceUsage(snapshot) {
  const values = [];
  for (const line of snapshot.split("\n")) {
    if (!/^\s*"PerformanceStatistics"\s*=/.test(line)) continue;
    const match = /"Device Utilization %"\s*=\s*(\d+(?:\.\d+)?)\s*(?=[,}])/.exec(line);
    if (match && Number(match[1]) <= 100) values.push(Number(match[1]));
  }
  return values.length ? Math.max(...values) : null;
}

async function readMacGpu(signal) {
  if (process.platform !== "darwin") return null;
  const {stdout}=await execute("/usr/sbin/ioreg",["-r","-c","IOAccelerator","-d","1","-l"],{
    signal,encoding:"utf8",timeout:1000,maxBuffer:4*1024*1024
  });
  return gpuDeviceUsage(stdout);
}

export function sampleGpu(enabled, read = readMacGpu, intervalMs = 500) {
  if (!enabled) return () => ({});
  let samples = 0, missing = 0, total = 0, peak = 0;
  const stop = samplePeriodically(read, value => {
    if (!Number.isFinite(value) || value < 0 || value > 100) { missing++; return; }
    samples++;
    total += value;
    peak = Math.max(peak,value);
  }, () => missing++, intervalMs);
  return () => {
    stop();
    return {gpu:{scope:"system-busiest-device",source:"IOAccelerator",samples,missing,
      peakPercent:samples ? peak : null,meanPercent:samples ? total/samples : null}};
  };
}
