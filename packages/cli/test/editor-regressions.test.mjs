import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { renderComposition } from "@kitsra/kavio-render";
import { composition, probe } from "../editor/project.mjs";
import { fixturePath, packageRoot, runCli, spawnCli, waitForStdout } from "./helpers/run-cli.mjs";

const media = { skip: process.env.KAVIO_EDITOR_E2E !== "1" };
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", ...args], { timeout: 30000 });
const load = async (path) => JSON.parse(await readFile(path, "utf8"));

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "kavio editor "));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  return cwd;
}

// Copy the published directory layout without workspace symlinks or a registry install.
async function installedPackages(cwd) {
  const dir = join(cwd, "node_modules", "@kitsra");
  const pkg = (name) => join(dir, "kavio-" + name);
  for (const name of ["cli", "builder", "schema", "core", "render", "browser-renderer", "ffmpeg", "render-worker"]) {
    const source = resolve(packageRoot, "..", name);
    await mkdir(pkg(name), { recursive: true });
    const files = (await load(join(source, "package.json"))).files;
    for (const file of ["package.json", "dist", ...(["cli", "render"].includes(name) ? ["editor"] : [])]) {
      if (file !== "package.json") assert.ok(files.includes(file), name + " must publish " + file);
      await cp(join(source, file), join(pkg(name), file), { recursive: true });
    }
  }
  return pkg;
}

test("installed preview and render harness serve both browser modules outside the monorepo", async (t) => {
  const cwd = await fixture(t);
  const pkg = await installedPackages(cwd);
  const file = fixturePath("valid-composition.json");
  const preview = spawnCli(["preview", file], { cwd, packageRoot: pkg("cli") });
  t.after(() => preview.kill("SIGTERM"));
  const [, url] = await waitForStdout(preview, /Kavio preview: (http:\/\/127\.0\.0\.1:\d+\/)/);
  const html = await (await fetch(url)).text();
  const map = JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/)[1]);
  assert.equal(map.imports["@kitsra/kavio-core"], "/vendor/core/index.js");
  const { createRenderHarnessServer } = await import(pathToFileURL(join(pkg("render"), "dist/index.js")));
  const harness = await createRenderHarnessServer({ composition: await load(file) });
  t.after(() => harness.close());
  for (const name of ["core", "browser-renderer"]) {
    const expected = await readFile(join(pkg(name), "dist/index.js"), "utf8");
    for (const origin of [url, harness.url]) {
      const response = await fetch(new URL("/vendor/" + name + "/index.js", origin));
      assert.equal(response.status, 200);
      assert.equal(await response.text(), expected);
    }
  }
});

async function editor(cwd, file, cliRoot = packageRoot) {
  async function cli(...args) {
    const result = await runCli(args, { cwd, packageRoot: cliRoot });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  await cli("edit", file, "--no-speech", "--out", "project");
  const project = await load(join(cwd, "project/edit.json"));
  async function render(start, end, output) {
    const scenes = [{ id: "cut", start, end }];
    await writeFile(join(cwd, "project/revision.json"), JSON.stringify({ ...project, scenes }));
    const result = await cli("edit-render", "project/revision.json", "--out", output);
    assert.equal(result.frames, Math.round((end - start) * project.fps));
    return join(cwd, output);
  }
  return { project, render };
}

test("installed edit-render shows only the retained second of a browser-decodable WebM", media, async (t) => {
  const cwd = await fixture(t);
  const pkg = await installedPackages(cwd);
  const require = createRequire(import.meta.resolve("@kitsra/kavio-render"));
  await symlink(dirname(require.resolve("playwright/package.json")), join(cwd, "node_modules/playwright"), "dir");
  ffmpeg("-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=1",
    "-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=1",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libvpx-vp9", join(cwd, "take.webm"));
  const { render } = await editor(cwd, "take.webm", pkg("cli"));
  const out = await render(1, 2, "blue.mp4");
  const rgb = ffmpeg("-i", out, "-vf", "scale=2:2,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "-");
  assert.equal(rgb.length, 30 * 12);
  for (let i = 0; i < rgb.length; i += 3) {
    assert.ok(rgb[i] < 30 && rgb[i + 2] > 200, "discarded red video visible at frame " + Math.floor(i / 12));
  }
});

function firstTone(path) {
  const pcm = ffmpeg("-i", path, "-af", "aresample=48000:async=1:first_pts=0", "-ac", "1", "-f", "s16le", "-");
  for (let sample = 0; sample < pcm.length / 2; sample++) {
    if (Math.abs(pcm.readInt16LE(2 * sample)) > 1000) return sample / 48000;
  }
  return Infinity;
}

test("33 one-frame cuts play in order with the shared source soundtrack", media, async (t) => {
  const cwd = await fixture(t);
  const file = join(cwd, "take.mp4");
  ffmpeg("-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=1",
    "-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=2",
    "-f", "lavfi", "-i", "sine=frequency=340:duration=3",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-map", "2:a",
    "-c:v", "libx264", "-c:a", "aac", file);
  const scenes = Array.from({ length: 33 }, (_, i) => ({
    id: String(i), start: (2 * i) / 30, end: (2 * i + 1) / 30,
  })).reverse();
  const doc = composition({ width: 160, height: 90, fps: 30, audio: true, words: [], scenes }, file);
  doc.exports[0].background = "#102030";
  const result = await renderComposition(doc, { preset: "cut", outDir: cwd });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const rgb = ffmpeg("-i", result.outputPath, "-vf", "scale=2:2,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "-");
  assert.equal(rgb.length, scenes.length * 12);
  for (const [i, scene] of scenes.entries()) {
    const channel = scene.start >= 1 ? 2 : 0;
    assert.ok(rgb[i * 12 + channel] > 200, "wrong picture at frame " + i);
  }
  assert.ok(Math.abs((await probe(result.outputPath)).audioDuration - 33 / 30) < 0.04);
});

test("the waveform, composition and cached edits preserve a delayed soundtrack", media, async (t) => {
  const cwd = await fixture(t);
  const source = join(cwd, "take.mp4");
  ffmpeg("-f", "lavfi", "-i", "testsrc2=s=160x90:r=24:d=3",
    "-itsoffset", "1", "-f", "lavfi", "-i", "sine=frequency=340:duration=1",
    "-c:v", "libx264", "-c:a", "aac", source);
  const { project, render } = await editor(cwd, "take.mp4");
  const onset = firstTone(source);
  assert.ok(Math.abs(onset - 1) < 0.04);
  assert.ok(Math.abs(project.waveform.findIndex((peak) => peak > 0.04) / 50 - onset) < 0.04);
  const doc = await load(join(cwd, "project/composition.json"));
  const result = await renderComposition(doc, { preset: "cut", outDir: cwd });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.ok(Math.abs(firstTone(result.outputPath) - onset) < 0.04);
  assert.ok(Math.abs(firstTone(await render(0, 3, "full.mp4")) - onset) < 0.04);
  assert.ok(Math.abs(firstTone(await render(0.4, 1.9, "later.mp4")) - (onset - 0.4)) < 0.04);
  assert.equal(firstTone(await render(1 / 30, 0.8, "before.mp4")), Infinity);
});

test("non-aligned trims and one-frame tails keep the requested frame count at 30 fps", media, async (t) => {
  for (const rate of [15, 24, 25, 60]) {
    const cwd = await fixture(t);
    ffmpeg("-f", "lavfi", "-i", "testsrc2=s=160x90:r=" + rate + ":d=1",
      "-c:v", "libx264", join(cwd, "take.mp4"));
    const { render } = await editor(cwd, "take.mp4");
    const file = await render(1 / 30, 0.8, "result.mp4");
    assert.equal((await probe(file)).frames, 23, "input fps " + rate);
    const tail = await render(29 / 30, 1, "tail.mp4");
    assert.equal((await probe(tail)).frames, 1, "last frame at input fps " + rate);
  }
});

test("30 to 24 fps displays the source picture active at each output timestamp", media, async t => {
  const cwd = await fixture(t);
  const input = join(cwd,"numbered.mp4");
  // Each lossless luma plane encodes the frame number, independently of the timestamps.
  ffmpeg("-f","lavfi","-i","nullsrc=s=32x32:r=30:d=3,geq=lum='16+2*N':cb=128:cr=128",
    "-c:v","libx264","-qp","0",input);
  const {planBaseVideo,renderFfmpegArgs} = await import("../../ffmpeg/dist/index.js");
  for (const offsetFrames of [0,1,7,24,25]) {
    const plan = planBaseVideo({
      asset:{src:input}, layer:{id:"test",asset:"take",offsetFrames,durationFrames:24},
      output:{width:32,height:32},fps:24
    });
    const args=renderFfmpegArgs(plan);
    const label=args.at(-1).match(/\[([^\]]+)\]$/)[1];
    const raw=ffmpeg(...args,"-map","["+label+"]","-pix_fmt","yuv420p","-f","rawvideo","-");
    assert.equal(raw.length,24*1536);
    for(let i=0;i<24;i++) assert.equal((raw[i*1536]-16)/2,Math.floor((i+offsetFrames)*30/24),
      "source frame at output tick "+(i+offsetFrames));
  }
});

test("VideoToolbox and software keep separate scene caches across joins", {
  skip: process.env.KAVIO_VIDEOTOOLBOX_E2E !== "1" || process.platform !== "darwin",
}, async (t) => {
  const cwd = await fixture(t);
  ffmpeg("-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=2",
    "-c:v", "libx264", join(cwd, "take.mp4"));
  const { project } = await editor(cwd, "take.mp4");
  const { motionKit } = await import("../editor/motion.mjs");
  project.scenes = [{ id: "a", start: 0, end: 0.6 }, { id: "b", start: 1, end: 1.8 }];
  for (const scene of project.scenes) scene.motion = [motionKit().make("lower", scene, project.fps)];
  await writeFile(join(cwd, "project/revision.json"), JSON.stringify(project));
  async function render(encoder, output) {
    const result = await runCli(["edit-render", "project/revision.json", "--encoder", encoder, "--out", output], { cwd });
    assert.equal(result.status, 0, result.stderr);
    assert.equal((await probe(join(cwd, output))).frames, 42);
    return JSON.parse(result.stdout);
  }
  assert.deepEqual((await render("videotoolbox", "apple.mp4")).rendered, ["a", "b"]);
  assert.deepEqual((await render("software", "cpu.mp4")).rendered, ["a", "b"]);
  assert.deepEqual((await render("videotoolbox", "cached.mp4")).reused, ["a", "b"]);
});
