import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStoryboard, storyboardFrames } from "@kitsra/kavio-render/editor";
import { runCli } from "./helpers/run-cli.mjs";

const project = {
  version: 1, duration: 2, width: 90, height: 160, fps: 30, source: "clip.mp4",
  audio: false, words: [], scenes: [
    { id: "one", start: 0, end: 1 }, { id: "two", start: 1.5, end: 2 }
  ],
};

test("join pairs follow output order and stay within the sample cap", async () => {
  assert.deepEqual(storyboardFrames(project), [0, 15, 29, 30, 37, 44]);
  assert.deepEqual(storyboardFrames(project, 4), [0, 29, 30, 44]);
  const many = { ...project, scenes: Array.from({ length: 60 }, (_, i) => ({ id: String(i), start: 0, end: 1 })) };
  const frames = storyboardFrames(many, 16);
  assert.equal(frames.length, 16);
  for (let i = 1; i < frames.length - 1; i += 2) assert.equal(frames[i] + 1, frames[i + 1]);
  await assert.rejects(createStoryboard("missing", "no-output", [-1]), RangeError);
  await assert.rejects(createStoryboard("missing", "no-output", Array(49).fill(0)), RangeError);
});

test("portrait VFR export uses decoded order, hashes and cleans incomplete boards", {
  skip: process.env.KAVIO_EDITOR_E2E !== "1"
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), "kavio storyboard "));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", ...args], { cwd });
  ff("-f", "lavfi", "-i", "color=red:s=90x160:r=30:d=1", "-f", "lavfi", "-i", "color=blue:s=90x160:r=30:d=0.5",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0,setpts=PTS+if(gte(N\\,30)\\,0.5/TB\\,0)",
    "-fps_mode", "vfr", "-c:v", "libx264", "clip.mp4");
  const stamps = execFileSync("ffprobe", ["-v", "error", "-show_frames", "-show_entries", "frame=pts_time",
    "-of", "json", "clip.mp4"], { cwd });
  const { frames } = JSON.parse(stamps);
  assert.equal(frames.length, 45);
  assert.ok(Number(frames[30].pts_time) - Number(frames[29].pts_time) > 0.5);
  await writeFile(join(cwd, "edit.json"), JSON.stringify(project));
  const result = await runCli(["storyboard", "clip.mp4", "--project", "edit.json", "--max-edge", "80",
    "--out", "board", "--json"], { cwd });
  assert.equal(result.status, 0, result.stdout);
  const { samples } = JSON.parse(result.stdout);
  const manifest = JSON.parse(await readFile(join(cwd, "board", "manifest.json"), "utf8"));
  assert.deepEqual(manifest.samples, samples);
  assert.deepEqual(samples.map(s => s.frame), [0, 15, 29, 30, 37, 44]);
  for (const sample of samples) {
    const file = join(cwd, "board", sample.file);
    assert.deepEqual([sample.width, sample.height], [45, 80]);
    assert.equal(sample.sha256, createHash("sha256").update(await readFile(file)).digest("hex"));
    const pixel = ff("-i", file, "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-");
    assert.ok(pixel[sample.frame < 30 ? 0 : 2] > 200);
  }
  const input = join(cwd, "clip.mp4");
  await assert.rejects(createStoryboard(input, join(cwd, "board"), [0]), { code: "EEXIST" });
  await assert.rejects(createStoryboard(input, join(cwd, "incomplete"), [1, 45]), /Missing decoded frame/);
  await assert.rejects(createStoryboard(join(cwd, "absent.mp4"), join(cwd, "missing"), [0]), { code: "ENOENT" });
  assert.deepEqual((await readdir(cwd)).sort(), ["board", "clip.mp4", "edit.json"]);
});

test("verified review decodes a private snapshot and rejects stale bytes before publishing", async t => {
  const { withVerifiedMedia } = await import("../../render/editor/verified-media.mjs");
  const cwd = await mkdtemp(join(tmpdir(), "kavio-verified-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const file = join(cwd, "clip.mp4");
  const original = Buffer.from("original");
  const digest = createHash("sha256").update(original).digest("hex");
  await writeFile(file, original);
  let privateCopy;
  await withVerifiedMedia(file, digest, undefined, async path => {
    privateCopy = path;
    await writeFile(file, "replaced");
    assert.deepEqual(await readFile(path), original);
  });
  await assert.rejects(readFile(privateCopy), { code: "ENOENT" });
  await assert.rejects(createStoryboard(file, join(cwd,"board"), [0], { expectedSha256: digest }),
    { code: "EXPORT_MISMATCH" });
  await assert.rejects(createStoryboard(file, join(cwd,"board"), [0], { expectedSha256: "bad" }),
    { code: "INVALID_EDIT" });
  const result = await runCli(["audit-media", file, "--expected-sha256", digest, "--json"]);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).errors[0].code, "EXPORT_MISMATCH");
  assert.deepEqual(await readdir(cwd), ["clip.mp4"]);
});
