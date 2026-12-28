// Measure complete CLI jobs in an isolated workspace. Inputs and outputs are
// private and temporary unless --review-dir retains two verified exports.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checksum } from "../../packages/render/editor/identity.mjs";
import { probe } from "../../packages/render/editor/project.mjs";
import { pilotReferences, checkPilot } from "./runtime-reference.mjs";
import { beginReview } from "./runtime-review.mjs";

const cli = fileURLToPath(new URL("../../bin/kavio.js", import.meta.url));
const showcase = fileURLToPath(new URL("../../site/assets/examples/kavio-all-motions-landscape.mp4", import.meta.url));
const fps = 25;
const overlay = process.argv.includes("--browser-overlay");
const inputs = process.argv.slice(2).filter(s => s !== "--browser-overlay");
const reviewDir = inputs[0]==="--review-dir" ? inputs.splice(0,2)[1] : undefined;
if (inputs.length > 1 || inputs[0]?.startsWith("--") || (process.argv.includes("--review-dir") && (!reviewDir || !inputs[0])))
  throw new Error("Expected [--browser-overlay] [--review-dir new-directory] [recording]");
const pilot = inputs.length ? resolve(inputs[0]) : null;
const root = await mkdtemp(join(tmpdir(), "kavio-profile-"));
const file = name => join(root, name);
const save = (name, data) => writeFile(file(name), JSON.stringify(data), { flag: "wx", mode: 0o600 });
const load = async name => JSON.parse(await readFile(file(name), "utf8"));
const ff = (...args) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-xerror", ...args],
  { cwd: root, timeout: 120000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore","pipe","pipe"] });
const report = { version: 1, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model,
  node: process.version, ffmpeg: ff("-version").toString().split("\n")[0], fps,
  sceneRenderer: overlay ? "browser-overlay" : "auto", workload: pilot ? "local-recording" : "generated-and-showcase", runs: [] };
let starts,stage="source",sourceDigest;
const verified={};

// Sum only descendants of this CLI process. RSS includes shared mappings,
// and the 100 ms sampler can miss short spikes. Keep the sample count.
function treeKiB(pid) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n");
  const children = new Map(), rss = new Map();
  for (const row of rows) {
    const [id, parent, size] = row.trim().split(/\s+/).map(Number);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(id);
    rss.set(id, size);
  }
  const visit = id => (rss.get(id) ?? 0) + (children.get(id) ?? []).reduce((n, child) => n + visit(child), 0);
  return visit(pid);
}

async function run(name, ...args) {
  stage=name;
  const start = performance.now();
  const row = {name};
  const child = spawn(process.execPath, [cli, "--json", ...args], { cwd: root, stdio: ["ignore","pipe","ignore"] });
  let stdout = "", peakKiB = 0, samples = 0;
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  const timer = setInterval(() => {
    const value = treeKiB(child.pid);
    if (value) { samples++; peakKiB = Math.max(peakKiB, value); }
  }, 100);
  try {
    const code = await new Promise((ok, fail) => {
      child.once("error", fail);
      child.once("close", ok);
    });
    const data = JSON.parse(stdout);
    if (code !== 0 || !data.ok) throw new Error(name + " failed: " + data.errors?.[0]?.code);
    return { data, row };
  } finally {
    clearInterval(timer);
    Object.assign(row,{elapsedMs:Math.round(performance.now()-start),peakKiB:peakKiB||null,samples});
    report.runs.push(row);
  }
}

async function fixtures() {
  const encode = ["-vf","scale=1920:1080:flags=neighbor","-c:v","libx264","-preset","ultrafast","-g","25","-qp","0"];
  ff("-f","lavfi","-i","color=black:s=32x18:r=25:d=2",...encode,"black.mp4");
  ff("-stream_loop","898","-i","black.mp4","-c","copy","prefix.mp4");
  ff("-f","lavfi","-i","nullsrc=s=32x18:r=25:d=2,geq=lum='30+3*N':cb=128:cr=128",...encode,"tail.mp4");
  await writeFile(file("concat.txt"), "file prefix.mp4\nfile tail.mp4\n");
  ff("-f","concat","-i","concat.txt","-c","copy","long.mp4");
  ff("-f","lavfi","-i","nullsrc=s=32x18:r=25:d=2,geq=lum='210-3*N':cb=128:cr=128",
    "-f","lavfi","-i","sine=frequency=600:sample_rate=48000:duration=2","-vf","scale=1920:1080:flags=neighbor",
    "-c:v","libvpx-vp9","-deadline","realtime","-cpu-used","8","-lossless","1","-c:a","pcm_s16le","second.mkv");
  // Use only the repository video's picture stream.
  ff("-i",showcase,"-an","-c:v","copy","showcase.mp4");
  return ["long.mp4","second.mkv","showcase.mp4"].map(file);
}

function gray(path, extra = []) {
  return ff(...extra,"-i",path,"-map","0:v:0","-vf","scale=32:18:flags=area,format=gray",
    "-fps_mode","passthrough","-f","rawvideo","-");
}
const bytes = 32 * 18;
function compare(actual, index, reference, frame) {
  let total = 0;
  for (let i=0; i<bytes; i++) total += Math.abs(actual[index*bytes+i] - reference[frame*bytes+i]);
  const error = total / bytes;
  assert.ok(error < 2.5, "decoded picture mismatch at output frame " + index + ", mean error " + error);
  return error;
}

async function profile() {
  const paths = pilot ? [pilot] : await fixtures();
  if (pilot) sourceDigest=await checksum(pilot);
  const metadata = await Promise.all(paths.map(p => probe(p,{restricted:!!pilot})));
  for (const info of metadata) assert.ok(info.width === 1920 && info.height === 1080 && info.duration >= 2,
    "Expected at least two seconds of landscape 1080p video.");
  if (!pilot) assert.equal(metadata[0].duration, 1800);
  report.sources = await Promise.all(paths.map(async (path,i) => ({
    codec: execFileSync("ffprobe", ["-v","error","-select_streams","v:0","-show_entries","stream=codec_name",
      "-of","csv=p=0",path], { encoding:"utf8" }).trim(),
    duration: metadata[i].duration, width: metadata[i].width, height: metadata[i].height, bytes: (await stat(path)).size,
  })));
  await run("ingest","edit", ...paths, "--no-speech","--fps",String(fps),"--silence","0","--out","cut");
  const project = await load("cut/edit.json");
  starts = pilot ? [0, Math.floor((metadata[0].duration-1)*fps/2)/fps, Math.floor((metadata[0].duration-1)*fps)/fps]
    : [1798.4,0.2,12];
  project.scenes = starts.map((start,i) => {
    const origin = pilot ? 0 : project.sources[i].offset;
    return { id:"clip-"+i, ...(pilot ? {} : { sourceIndex:i }), start:origin+start, end:origin+start+1 };
  });
  await save("cut/base.json", project);
  const info = (await run("inspect","edit-inspect","cut/base.json")).data;
  assert.equal(info.frames, 75);
  await save("request.json", { baseRevision:info.revision, operations:[{ op:"trim_scene", id:"clip-1",
    start: project.scenes[1].start+0.2, end: project.scenes[1].end }] });
  const reference = pilot ? null : [gray(file("tail.mp4")),gray(paths[1]),gray(paths[2],["-ss","12","-t","1"])];
  stage="reference";
  const excerpts = pilot ? pilotReferences(pilot,starts,metadata[0].audio) : null;
  let coldHash;
  for (const name of ["cold","repeat","revision"]) {
    const revision = name === "revision";
    if (revision) await run("apply","edit-apply","cut/base.json","--ops","request.json","--out","cut/next.json");
    const out = file(name+".mp4");
    const { data,row } = await run(name,"edit-render",revision ? "cut/next.json" : "cut/base.json","--out",out,"--scene-renderer",report.sceneRenderer);
    stage=name+"-verification";
    const frames = revision ? 70 : 75;
    assert.equal(data.frames, frames);
    assert.equal(data.backends[overlay ? "browser-overlay" : "ffmpeg-direct"], 3);
    assert.deepEqual(data.rendered, name === "cold" ? ["clip-0","clip-1","clip-2"] : revision ? ["clip-1"] : []);
    const output = await probe(out);
    assert.equal(output.frames,frames);
    assert.ok(Math.abs(output.audioDuration - frames/fps) <= 1/fps);
    const decoded = gray(out);
    assert.equal(decoded.length,frames*bytes);
    const hash = await checksum(out);
    if (pilot) verified[name+".mp4"]=hash;
    if (name === "cold") coldHash = hash;
    else if (!revision) assert.equal(hash,coldHash);
    else assert.notEqual(hash,coldHash);
    Object.assign(row, { frames, rendered:data.rendered.length, reused:data.reused.length,
      audioDurationSeconds:output.audioDuration, bytes:(await stat(out)).size });
    if (excerpts) row.sourceCheck=checkPilot(excerpts,decoded,out,revision);
    if (reference) {
      let maxError = 0;
      for (let i=0;i<frames;i++) {
        const part = i<25 ? 0 : i<frames-25 ? 1 : 2;
        const expected = part === 0 ? 10+i : part === 1 ? i-25+(revision ? 10 : 5) : Math.floor((i-frames+25)*30/fps);
        maxError = Math.max(maxError,compare(decoded,i,reference[part],expected));
      }
      row.maxFrameMeanLumaError = Number(maxError.toFixed(3));
      const pcm = ff("-i",out,"-map","0:a:0","-ac","1","-ar","48000","-f","s16le","-");
      const audible = [];
      for (let i=0;i<pcm.length/2;i++) if (Math.abs(pcm.readInt16LE(i*2))>1000) audible.push(i);
      assert.ok(Math.abs(audible[0]/48000-1)<0.01 && Math.abs(audible.at(-1)/48000-(frames/fps-1))<0.01);
    }
  }
  const folders = await readdir(file("cut/.kavio-scenes"));
  report.cachedScenes = folders.filter(n => /^[0-9a-f]{64}$/.test(n)).length;
  if (pilot) {
    stage="source-identity";
    assert.equal(await checksum(pilot),sourceDigest);
  }
  return report;
}

try {
  const finish=reviewDir ? await beginReview(resolve(reviewDir)) : null;
  let passed=false;
  try {
    await profile();
    passed=true;
  } catch(error) {
    if (!pilot) throw error;
    throw new Error("Recording profile failed at "+stage);
  } finally {
    if (finish) await finish({report,root,passed,starts,stage,sourceDigest,verified});
  }
  console.log(JSON.stringify(report,null,2));
}
finally { await rm(root, { force:true, recursive:true }); }
