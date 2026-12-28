import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditComposition } from "@kitsra/kavio-render/editor";
import { runCli } from "./helpers/run-cli.mjs";

const e2e = { skip: process.env.KAVIO_EDITOR_E2E !== "1" };
function fixture() {
  return {
    version: "0.1", composition: { width: 640, height: 360, fps: 30, durationFrames: 60 },
    assets: {}, exports: [{ name: "cut", format: "mp4", width: 640, height: 360, fps: 30 }],
    layers: [{ id: "title", type: "text", text: "Wide heading", startFrame: 10, durationFrames: 20,
      style: { wrap: false, fontSize: 32 }, size: { width: 350, height: 70 },
      position: { x: 50, y: 50 }, anchor: "top-left" }],
  };
}
async function temp(t) {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-audit-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  return cwd;
}

test("offline asset preflight reports missing media, fonts and remote URLs without rendering", async t => {
  const cwd = await temp(t);
  const doc = fixture();
  doc.assets = {
    absent: { type: "image", src: "absent.png" },
    family: { type: "font", family: "Local", src: "absent.woff2" },
    remote: { type: "video", src: "https://example.invalid/video.mp4" },
  };
  const report = await auditComposition(doc, { assetRoot: cwd });
  assert.equal(report.passed, false);
  assert.deepEqual(report.sampledFrames, []);
  assert.deepEqual(report.issues.map(i => i.code), ["MEDIA_MISSING", "FONT_MISSING", "REMOTE_ASSET"]);
  assert.equal(doc.assets.absent.src, "absent.png");
  for (const frames of [[], [60], [-1], [1.5], Array(121).fill(0)])
    await assert.rejects(auditComposition(doc, { frames }), RangeError);
  await assert.rejects(auditComposition(doc, { inset: 180 }), RangeError);
});

test("video gaps consider overlapping coverage and resolve assets relative to the document", async t => {
  const cwd = await temp(t);
  const doc = fixture();
  doc.assets = { clip: { type: "video", src: "clip.mp4" } };
  await writeFile(join(cwd, "clip.mp4"), "presence only");
  doc.layers = [[0, 20], [5, 5], [25, 30]].map(([startFrame, durationFrames], i) =>
    ({ id: "clip" + i, type: "video", asset: "clip", startFrame, durationFrames }));
  const audit = async () => {
    await writeFile(join(cwd, "doc.json"), JSON.stringify(doc));
    const result = await runCli(["audit", join(cwd, "doc.json"), "--json"]);
    assert.equal(result.status, 0, result.stdout);
    return JSON.parse(result.stdout).issues;
  };
  const [gap] = await audit();
  assert.deepEqual([gap.code, gap.startFrame, gap.endFrame], ["VIDEO_GAP", 20, 25]);
  doc.exports.push({ name: "poster", format: "png", width: 640, height: 360, frame: 24 });
  const inspectPoster = () => auditComposition(doc, { preset: "poster", assetRoot: cwd });
  const [still] = (await inspectPoster()).issues;
  assert.deepEqual([still.code, still.startFrame, still.endFrame], ["VIDEO_GAP", 24, 25]);
  doc.exports[1].frame = 25;
  assert.deepEqual((await inspectPoster()).issues, []);
  doc.layers[2].startFrame = 20;
  assert.deepEqual(await audit(), []);
});

test("Chromium layout measures active text only, missing family, overflow and safe zone controls", e2e, async () => {
  const doc = fixture();
  const layer = doc.layers[0];
  const clean = await auditComposition(doc, { inset: 20 });
  assert.deepEqual(clean.issues, []);
  assert.deepEqual(clean.sampledFrames, [0, 10, 20, 29, 59]);
  layer.style.fontFamily = "DefinitelyAbsentKavioFamily";
  const missing = await auditComposition(doc);
  assert.deepEqual(missing.issues.map(i => [i.code, i.element, i.startFrame, i.endFrame]),
    [["FONT_MISSING", "title", 10, 30]]);
  delete layer.style.fontFamily;
  layer.size.width = 42;
  layer.position.x = 2;
  const report = await auditComposition(doc, { frames: [30, 10, 10, 9], inset: 20 });
  assert.equal(report.passed, false);
  assert.deepEqual(report.sampledFrames, [9, 10, 30]);
  assert.deepEqual(report.issues.map(i => i.code).sort(), ["SAFE_ZONE", "TEXT_OVERFLOW"]);
  for (const finding of report.issues) {
    assert.equal(finding.element, "title");
    assert.equal(finding.startFrame, 10);
    assert.equal(finding.endFrame, 11);
    assert.ok(finding.hint);
  }
  layer.position.x = 600;
  assert.ok((await auditComposition(doc, { frames: [10] })).issues.some(i => i.code === "OUTSIDE_CANVAS"));
});

test("Chromium audit reports only visible overlapping text and caption fragments", e2e, async () => {
  const doc = fixture();
  doc.layers.push({
    id: "caption", type: "caption", startFrame: 10, durationFrames: 20,
    position: { x: 50, y: 50 }, anchor: "top-left", size: { width: 350, height: 70 },
    source: { kind: "inline", cues: [{ startFrame: 0, endFrame: 20, text: "Caption overlap", words: [] }] },
    style: { wrap: false, fontSize: 32 },
  });
  const collisions = report => report.issues.filter(issue => issue.code === "TEXT_COLLISION");
  let report = await auditComposition(doc, { frames: [10] });
  assert.deepEqual(collisions(report).map(issue => [issue.element, issue.otherElement, issue.startFrame, issue.endFrame]),
    [["title", "caption", 10, 11]]);
  assert.equal(collisions(report)[0].severity, "review");
  assert.equal("text" in collisions(report)[0], false);

  doc.layers[1].position.y = 150;
  report = await auditComposition(doc, { frames: [10] });
  assert.deepEqual(collisions(report), [], "adjacent or separated text is not a collision");
  doc.layers[1].position.y = 50;
  doc.layers[1].opacity = 0;
  report = await auditComposition(doc, { frames: [10] });
  assert.deepEqual(collisions(report), [], "hidden caption is ignored");
  doc.layers[1].opacity = 1;
  doc.layers[1].startFrame = 40;
  report = await auditComposition(doc, { frames: [10] });
  assert.deepEqual(collisions(report), [], "inactive caption is ignored");
});

test("media audit distinguishes full-scale PCM and stream duration drift from clean audio", e2e, async t => {
  const cwd = await temp(t);
  async function audit(name, duration, level) {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=160x90:r=30:d=1",
      "-f", "lavfi", "-i", "aevalsrc=" + level + ":s=48000:d=" + duration,
      "-c:v", "libx264", "-c:a", "pcm_f32le", name], { cwd });
    const result = await runCli(["audit-media", name, "--json"], { cwd });
    assert.equal(result.status, 0, result.stdout);
    return JSON.parse(result.stdout);
  }
  const clean = await audit("clean.mov", 1, 0.2);
  assert.deepEqual(clean.issues, []);
  const broken = await audit("broken.mov", 0.5, 1);
  assert.equal(broken.passed, false);
  assert.equal(broken.clippedSamples, 24000);
  assert.deepEqual(broken.issues.map(i => i.code), ["AV_DRIFT", "AUDIO_CLIPPING"]);
  assert.equal(broken.issues[1].endFrame, 15);
});

test("named export audit follows the actual canvas, text override and poster frame", e2e, async t => {
  const cwd = await temp(t);
  const doc = fixture();
  doc.exports.push({ name: "story", format: "mp4", width: 180, height: 360,
    layerOverrides: { title: { position: { x: 120 }, style: { fontSize: 64 } } } },
    { name: "poster", format: "png", width: 640, height: 360, frame: 15,
      layerOverrides: { title: { size: { width: 32 } } } });
  const original = structuredClone(doc);
  const clean = await auditComposition(doc, { preset: "cut", frames: [15] });
  assert.equal(clean.passed, true);
  assert.deepEqual(clean.issues, []);
  const portrait = await auditComposition(doc, { preset: "story", frames: [15] });
  assert.deepEqual([portrait.preset, portrait.width, portrait.height], ["story", 180, 360]);
  assert.ok(portrait.issues.some(i => i.code === "OUTSIDE_CANVAS"));
  assert.ok(portrait.issues.some(i => i.code === "TEXT_OVERFLOW"));
  assert.deepEqual(doc, original);
  await assert.rejects(auditComposition(doc, { preset: "story", inset: 90 }), RangeError);
  await assert.rejects(auditComposition(doc, { preset: "unknown" }), /Unknown export/);
  await assert.rejects(auditComposition(doc, { preset: {} }), /named export/);
  await assert.rejects(auditComposition(doc, { preset: "poster", frames: [14] }), /selected frame/);
  const file = join(cwd, "doc.json");
  await writeFile(file, JSON.stringify(doc));
  const result = await runCli(["audit", file, "--export", "poster", "--json"]);
  assert.equal(result.status, 0, result.stdout);
  const poster = JSON.parse(result.stdout);
  assert.equal(poster.preset, "poster");
  assert.deepEqual(poster.sampledFrames, [15]);
  assert.equal(poster.passed, false);
  assert.ok(poster.issues.some(i => i.code === "TEXT_OVERFLOW" && i.startFrame === 15));
});

test("quoted primary family with an embedded comma is checked as one loaded face", e2e, async () => {
  const { fileURLToPath } = await import("node:url");
  const doc = fixture();
  doc.assets.face = { type: "font", family: "Local, Serif",
    src: fileURLToPath(new URL("../../../native/vendor/filmcraft/assets/fonts/NotoSerif-Regular.ttf", import.meta.url)) };
  doc.exports[0].layerOverrides = { title: { style: { fontFamily: '"Local, Serif", sans-serif' } } };
  const report = await auditComposition(doc, { preset: "cut", frames: [10] });
  assert.deepEqual(report.sampledFrames, [10]);
  assert.deepEqual(report.issues, []);
});

test("matching boundaries cannot hide dropped audio, but continuous silence passes", e2e, async t => {
  const cwd = await temp(t);
  async function check(name, filter) {
    execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","color=s=160x90:r=30:d=2",
      "-f","lavfi","-i","anullsrc=r=48000:cl=stereo:d=2","-af",filter,
      "-c:v","libx264","-c:a","aac",name], {cwd});
    const result = await runCli(["audit-media",name,"--json"], {cwd});
    assert.equal(result.status,0,result.stdout);
    const audit = JSON.parse(result.stdout);
    assert.equal(audit.startDeltaSeconds,0);
    assert.equal(audit.endDeltaSeconds,0);
    return audit;
  }
  const clean = await check("silence.mp4","anull");
  assert.deepEqual(clean.issues,[]);
  assert.equal(clean.passed,true);
  const broken = await check("holes.mp4","aselect='not(between(t,0.5,0.8)+between(t,1.3,1.4))'");
  assert.equal(broken.passed,false);
  assert.equal(broken.issues.length,1);
  const [gap] = broken.issues;
  assert.equal(gap.code,"AUDIO_GAP");
  assert.equal(gap.element,"audio:0");
  assert.equal(gap.severity,"error");
  assert.ok(gap.hint);
  assert.equal(gap.occurrences,2);
  assert.ok(gap.deltaSeconds>0.27 && gap.deltaSeconds<0.33);
  assert.equal(gap.startFrame,15);
  assert.equal(gap.endFrame,25);
});

test("audio clock detects overlapping timestamps and locates clipping after an internal gap",e2e,async t=>{
  const cwd = await temp(t);
  const generate = async (name,duration,filter) => {
    execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=s=160x90:r=60:d=2",
      "-f","lavfi","-i","aevalsrc=if(between(t\\,1.5\\,1.6)\\,1.5*sin(2*PI*440*t)\\,0):s=48000:d="+duration,
      "-af",filter,"-c:v","libx264","-c:a","aac",name],{cwd});
    const result = await runCli(["audit-media",name,"--json"],{cwd});
    assert.equal(result.status,0,result.stdout);
    return JSON.parse(result.stdout);
  };
  const compressed = await generate("overlap.mp4",2.1,"asetpts='PTS-if(gte(T,1),4800,0)'");
  assert.equal(compressed.passed,false);
  const overlap = compressed.issues.find(i=>i.code==="AUDIO_OVERLAP");
  assert.ok(overlap.deltaSeconds < -1/60);
  assert.ok(overlap.startFrame>=57 && overlap.endFrame<=62);
  const dropped = await generate("gap.mp4",2,"aselect='not(between(t,0.5,0.8))'");
  assert.equal(dropped.issues[0].code,"AUDIO_GAP");
  const clipping = dropped.issues.find(i=>i.code==="AUDIO_CLIPPING");
  // Fill timestamp holes with silence to get an independent playback clock.
  // AAC encoder limiting can change how many samples actually clip.
  const pcm = execFileSync("ffmpeg",["-v","error","-i","gap.mp4","-map","0:a:0",
    "-af","aresample=async=1:first_pts=0","-f","f32le","-"],{cwd});
  const clipped = [];
  for (let i=0;i<pcm.length;i+=4)
    if (Math.abs(pcm.readFloatLE(i))>=1) clipped.push(Math.floor(i/4/800));
  assert.ok(clipped.length>0 && clipped[0]>=89);
  assert.equal(clipping.startFrame,clipped[0]);
  assert.equal(clipping.endFrame,clipped.at(-1)+1);
});

test("dense text review reports partial collision evidence without exposing copy", e2e, async () => {
  const doc = fixture();
  doc.layers = Array.from({ length: 34 }, (_, i) => ({ ...doc.layers[0], id: "title-" + i }));
  const report = await auditComposition(doc, { frames: [10] });
  assert.equal(report.issues.filter(row => row.code === "TEXT_COLLISION").length, 16);
  const limits = report.issues.filter(row => row.code === "COLLISION_LIMIT");
  assert.equal(limits.length, 1);
  assert.equal(limits[0].severity, "review");
  assert.equal(report.passed, true);
  assert.doesNotMatch(JSON.stringify(report), /Wide heading/);
});
