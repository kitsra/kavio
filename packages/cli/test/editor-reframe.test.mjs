import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeEdit, composition, inspectEdit, planEdits, reframeEdit, validateProject } from "@kitsra/kavio-render/editor";
import { focusAt, framedLayers } from "@kitsra/kavio-render/editor/framing";
import { runCli } from "./helpers/run-cli.mjs";

const project = { version: 1, duration: 2, width: 320, height: 180, fps: 20,
  audio: true, source: "talk.mp4", words: [], scenes: [{ id: "s1", start: 0, end: 2 }] };
const baseRevision = inspectEdit(project).revision;
const left = { x: 0.15, y: 0.25, width: 0.1, height: 0.3 };
const right = { ...left, x: 0.75 };
const samples = Array.from({ length: 8 }, (_, i) => ({ time: i / 4, faces: [left, right] }));
const zones = [{ left: 0, right: 0.45, speaker: "a" }, { left: 0.55, right: 1, speaker: "b" }];
const overrides = [{ start: 1.5, end: 2, x: 0.2, y: 0.5 }];
const source = { samples, zones, overrides };
const config = { width: 90, height: 160, sources: [source] };

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-reframe-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const file = join(cwd, "talk.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
    "color=red:s=160x180:r=20:d=2[a];color=blue:s=160x180:r=20:d=2[b];[a][b]hstack",
    "-f", "lavfi", "-i", "sine=frequency=600:duration=2", "-c:v", "libx264", "-c:a", "aac", file]);
  const cache = join(cwd, ".kavio-analysis");
  const analysis = await analyzeEdit(project, [file], cache, { providers: [{
    id: "fixture", version: "1", diarize: () => [
      { speaker: "a", start: 0, end: 0.5 }, { speaker: "b", start: 0.5, end: 1.25 },
      { speaker: "a", start: 1, end: 1.25 }, { speaker: "off", start: 1.25, end: 2 },
    ],
  }] });
  for (const [name, data] of Object.entries({ project, config, analysis }))
    await writeFile(join(cwd, name + ".json"), JSON.stringify(data));
  async function cli(...args) {
    const { stdout, status, stderr } = await runCli([...args, "--json"], { cwd });
    assert.equal(status, 0, stdout + stderr);
    return JSON.parse(stdout);
  }
  return { file, cache, analysis, cli, cwd };
}

test("speaker framing, overlap, off-camera fallback and manual override survive real export", async t => {
  const { cwd, cli, file } = await setup(t);
  const report = await cli("edit-reframe", "project.json", "--revision", baseRevision, "--config", "config.json",
    "--analysis", "analysis.json", "--out", "portrait.json");
  assert.deepEqual(report.decisions[0].map(d => [d.frame, d.reason]),
    [[0,"speaker"],[10,"speaker"],[20,"overlap"],[25,"missing"],[30,"manual"]]);
  const portrait = JSON.parse(await readFile(join(cwd, "portrait.json"), "utf8"));
  assert.equal(report.revision, inspectEdit(portrait).revision);
  const doc = composition(portrait, [file]);
  assert.deepEqual(doc.layers.map(l => [l.startFrame,l.durationFrames,l.fit]),
    [[0,20,"cover"],[20,10,"contain"],[30,10,"cover"]]);
  assert.equal(doc.audio.length, 1);
  assert.equal(doc.audio[0].durationFrames, 40);
  const render = await cli("edit-render", "portrait.json", "--out", "portrait.mp4");
  assert.equal(render.frames, 40);
  const frames = execFileSync("ffmpeg", ["-v", "error", "-i", join(cwd,"portrait.mp4"),
    "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], { maxBuffer: 3000000 });
  assert.equal(frames.length, 40 * 90 * 160 * 3);
  const pixel = (frame, x, y) => {
    const index = ((frame * 160 + y) * 90 + x) * 3;
    const [r,g,b] = frames.subarray(index, index + 3);
    return r > 180 ? "red" : b > 180 ? "blue" : r+g+b < 45 ? "black" : "other";
  };
  assert.deepEqual([0,9,10,19,20,25,29,30,39].map(f => pixel(f,45,20)),
    ["red","red","blue","blue","black","black","black","red","red"]);
  assert.equal(pixel(25,10,80), "red");
  assert.equal(pixel(25,80,80), "blue");
  const next = planEdits(portrait, { baseRevision: report.revision, operations: [
    { op: "trim_scene", id: "s1", start: 0.5, end: 1.5 }, { op: "duplicate_scene", id: "s1" },
  ] }, [file]);
  assert.deepEqual(next.document.layers.map(l => l.offsetFrames), [10,20,10,20]);
  assert.equal(next.document.layers[0].crop.keyframes[0].x, next.document.layers[2].crop.keyframes[0].x);
});

test("detection gaps, cuts, identity checks and manual bounds fail safely", async t => {
  const { file, analysis } = await setup(t);
  const run = opts => reframeEdit(project, [file], { ...config, baseRevision, analysis, ...opts });
  const corrected = structuredClone(analysis);
  corrected.recordings[0].cuts = [{ time: 0.15, score: 0.7 }];
  const result = await run({ analysis: corrected, sources: [{ samples: [samples[0]], zones }] });
  assert.deepEqual(result.project.framing.tracks[0].at(-1), { frame: 3, wide: true });
  const unknown = await run({ sources: [{ samples }] });
  assert.deepEqual(unknown.project.framing.tracks[0], [{ frame: 0, wide: true }]);
  await assert.rejects(run({ baseRevision: "old" }), { code: "STALE_REVISION" });
  corrected.recordings[0].sha256 = "stale";
  await assert.rejects(run({ analysis: corrected }), /Media changed/);
  await assert.rejects(run({ sources: [{ overrides: [{ start: 0, end: 1, x: 2, y: 0 }] }] }), /manual/);
  assert.throws(() => validateProject({ ...project, framing: { version: 1, tracks: [[{ frame: 0, x: -1, y: 0 }]] } }));
});

test("long tracking segments interpolate at trim and expression boundaries", () => {
  const keys = Array.from({length: 70}, (_,i) => ({frame: i*4, x: i/70, y: 0.5}));
  const layers = framedLayers({ id:"v", startFrame: 0, offsetFrames: 3, durationFrames: 260 }, keys);
  assert.ok(layers.length >= 3);
  for (const layer of layers) {
    assert.ok(layer.crop.keyframes.length <= 26);
    for (const key of layer.crop.keyframes)
      assert.equal(key.x, focusAt(keys, key.frame + layer.offsetFrames).x);
  }
  assert.equal(layers.reduce((n,l) => n+l.durationFrames,0), 260);
});

test("local Vision safely returns wide for a faceless source", { skip: process.platform !== "darwin" || process.env.KAVIO_VISION_E2E !== "1" }, async t => {
  const { cli } = await setup(t);
  const result = await cli("edit-reframe", "project.json", "--vision", "--revision", baseRevision, "--out", "wide.json");
  assert.deepEqual(result.decisions, [[{ frame: 0, reason: "missing", wide: true }]]);
});

test("portrait review scrubs between cropped and wide without changing the saved track",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
    const { createRequire } = await import("node:module");
    const { pathToFileURL } = await import("node:url");
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const { reviewHtml } = await import("../editor/project.mjs");
    const { cwd, file, analysis } = await setup(t);
    const { project: portrait } = await reframeEdit(project, [file], { ...config, baseRevision, analysis });
    execFileSync("ffmpeg", ["-v", "error", "-i", file, "-an", "-c:v", "libvpx", join(cwd,"talk.webm")]);
    portrait.source = "talk.webm";
    const html = join(cwd, "portrait.html");
    await writeFile(html, await reviewHtml(portrait));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(pathToFileURL(html).href);
    const video = page.locator("#source");
    for (const [time, fit, side] of [[0.1,"cover","left"],[0.7,"cover","right"],[1.2,"contain"],[1.7,"cover","left"]]) {
      await video.evaluate((v, time) => { v.currentTime = time; }, time);
      await page.waitForFunction(([fit, side]) => {
        const video = document.querySelector("#source");
        const x = parseFloat(video.style.objectPosition);
        return !video.seeking && video.style.objectFit === fit && (!side || (side === "left" ? x < 20 : x > 80));
      }, [fit, side], { timeout: 5000 });
    }
    const downloading = page.waitForEvent("download");
    await page.locator("#download").click();
    const download = await downloading;
    assert.deepEqual(JSON.parse(await readFile(await download.path(), "utf8")).framing, portrait.framing);
    assert.deepEqual(errors, []);
  });

test("moving faces smooth within a shot, reset across cuts and render across bounded segments", async t => {
  const { file, cwd, cli, analysis } = await setup(t);
  const faces = Array.from({ length: 40 }, (_, i) => ({ time: i / 20,
    faces: [{ ...left, x: 0.15 + i * 0.002 }] }));
  const moving = await reframeEdit(project, [file], { ...config, baseRevision, sources: [{ samples: faces }] });
  const keys = moving.project.framing.tracks[0];
  const visible = 90 / 160 / (320 / 180);
  assert.ok(keys[1].x > keys[0].x && keys[1].x < (0.202 - visible / 2) / (1 - visible));
  assert.ok(composition(moving.project, [file]).layers.length >= 2);
  await writeFile(join(cwd, "moving.json"), JSON.stringify(moving.project));
  assert.equal((await cli("edit-render", "moving.json", "--out", "moving.mp4")).frames, 40);
  analysis.recordings[0].speakers = null;
  analysis.recordings[0].cuts = [{ time: 0.5, score: 0.8 }];
  faces[10].faces = [right];
  const reset = await reframeEdit(project, [file], { ...config, baseRevision, analysis, sources: [{ samples: faces }] });
  assert.equal(reset.project.framing.tracks[0].find(k => k.frame === 10).cut, true);
  assert.ok(focusAt(reset.project.framing.tracks[0], 10).x > 0.9);
});
