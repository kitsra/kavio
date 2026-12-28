import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createVideoProxyLadder } from "../dist/index.js";
import { selectPreviewProxies } from "../../browser-renderer/dist/index.js";

test("portrait ladder uses measured display widths, preserves timing and audio and avoids upscaling",async t=>{
  const root = await mkdtemp(join(tmpdir(),"kavio-ladder-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const src = join(root,"original.mp4"),dir=join(root,"preview");
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc2=s=120x240:r=24:d=0.5",
    "-f","lavfi","-i","sine=frequency=440:duration=0.5","-c:v","libx264","-c:a","aac",src]);
  const master = await readFile(src);
  const ladder = await createVideoProxyLadder(src,dir,{maxEdges:[320,128,240,640]});
  const variants = JSON.parse(await readFile(ladder.manifest,"utf8"));
  assert.deepEqual(variants,ladder.variants);
  assert.deepEqual(variants.map(v=>[v.width,v.height]),[[64,128],[120,240]]);
  assert.equal(selectPreviewProxies({clip:variants},50,2).clip,"proxy-240.mp4");
  assert.equal(selectPreviewProxies({clip:variants},160).clip,undefined);
  assert.equal((await readdir(dir)).length,3);
  for(const item of variants) {
    const {streams}=JSON.parse(execFileSync("ffprobe",["-v","error","-count_frames","-show_entries",
      "stream=codec_type,nb_read_frames","-of","json",join(dir,item.src)]));
    assert.equal(+streams.find(s=>s.codec_type==="video").nb_read_frames,12);
    assert.ok(streams.some(s=>s.codec_type==="audio"));
  }
  await assert.rejects(createVideoProxyLadder(src,dir),/EEXIST/);
  const cli = fileURLToPath(new URL("../../cli/dist/index.js",import.meta.url));
  const folder = join(root,"cli");
  execFileSync(process.execPath,[cli,"proxy",src,"--out",folder,"--edges","128,240"]);
  assert.deepEqual(JSON.parse(await readFile(join(folder,"variants.json"),"utf8")),variants);
  assert.deepEqual(await readFile(src),master);
});

test("proxy ladder refuses malformed edges, cancellation and unavailable sources without partial output",async t=>{
  const root=await mkdtemp(join(tmpdir(),"kavio-ladder-fail-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dest=join(root,"output");
  for (const maxEdges of [[],[64,64],[65],[4000],[64,66,68,70,72,74,76]]) {
    await assert.rejects(createVideoProxyLadder("missing",dest,{maxEdges}),RangeError);
  }
  await assert.rejects(createVideoProxyLadder("missing",dest,{signal:AbortSignal.abort()}),{name:"AbortError"});
  await assert.rejects(createVideoProxyLadder(join(root,"missing"),dest),/ENOENT/);
  assert.deepEqual(await readdir(root),[]);
});

test("WebM CLI proxies retain every source picture at the 60 fps presentation boundary", async t => {
  const root = await mkdtemp(join(tmpdir(), "kavio-webm-clock-"));
  t.after(() => rm(root, {recursive:true, force:true}));
  const src = join(root, "master.mp4"), out = join(root, "ladder");
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=60:d=1",
    "-f", "lavfi", "-i", "sine=frequency=600:duration=1", "-c:v", "libx264", "-c:a", "aac", src]);
  const cli = fileURLToPath(new URL("../../cli/dist/index.js", import.meta.url));
  execFileSync(process.execPath, [cli, "proxy", src, "--out", out, "--edges", "160", "--format", "webm"]);
  const [variant] = JSON.parse(await readFile(join(out, "variants.json"), "utf8"));
  assert.equal(variant.src, "proxy-160.webm");
  const file = join(out, variant.src);
  const pts = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0",
    "-show_entries", "frame=pts_time", "-of", "json", file])).frames;
  assert.equal(pts.length, 60);
  for (const [i, frame] of pts.entries()) assert.equal(Number(frame.pts_time), Math.floor(i * 1000 / 60) / 1000);
  const hashes = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-an", "-vf",
    "fps=60:start_time=0:round=up:eof_action=pass", "-f", "framemd5", "-"], {encoding:"utf8"});
  const frames = hashes.split("\n").filter(line => line.startsWith("0,"));
  assert.equal(new Set(frames.map(line => line.split(",").at(-1))).size, 60);
  await assert.rejects(createVideoProxyLadder(src, join(root, "invalid"), {format:"mov"}), /mp4 or webm/);
});
