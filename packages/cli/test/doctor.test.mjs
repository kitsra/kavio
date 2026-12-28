import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "./helpers/run-cli.mjs";

async function doctor(t, args, env = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-doctor-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const missing = join(cwd, "sensitive-model-path");
  const options = { cwd, timeout: 30000, env: {
    ...process.env, TMPDIR: cwd, KAVIO_NATIVE_BINARY: missing, KAVIO_WHISPER_PYTHON: missing,
    KAVIO_WHISPER_MODEL: missing, ...env,
  } };
  const result = await promisify(execFile)(process.execPath, [
    join(packageRoot, "dist/index.js"), "--json", "doctor", ...args,
  ], options).catch(error => error);
  assert.equal(result.stderr, "");
  assert.ok(!result.stdout.includes(missing));
  assert.deepEqual(await readdir(cwd), []);
  return { status: result.code ?? 0, ...JSON.parse(result.stdout) };
}

test("doctor reports absent PATH tools, browser, bad override and optional components without downloading", async t => {
  const report = await doctor(t, [], {
    PATH: "", KAVIO_FFMPEG_PATH: "/missing/ffmpeg", PLAYWRIGHT_BROWSERS_PATH: "/missing/playwright", KAVIO_CHROMIUM_PATH: "/missing/browser",
  });
  assert.equal(report.status, 1);
  assert.equal(report.ok, false);
  assert.equal(report.required, "render");
  assert.deepEqual(report.workflows.render.blockers, ["ffmpeg", "ffprobe", "renderer", "chromium"]);
  assert.deepEqual(report.workflows.transcribe.blockers, ["ffprobe", "python", "model"]);
  assert.ok(report.checks.filter(row => !row.available).every(row => row.code && row.hint));
});

test("doctor rejects unsupported workflow names", async t => {
  const report = await doctor(t, ["--require", "anything"]);
  assert.equal(report.status, 2);
  assert.equal(report.errors[0].code, "INVALID_ARGUMENT");
});

test("doctor separates local edit prerequisites from render, transcription and native paths", {
  skip: process.env.KAVIO_EDITOR_E2E !== "1",
}, async t => {
  const video = await doctor(t, ["--require", "render-video"], { KAVIO_CHROMIUM_PATH: "/missing/browser" });
  assert.equal(video.status, 0);
  assert.deepEqual(video.workflows.render.blockers, ["chromium"]);
  const edit = await doctor(t, ["--require", "edit"], { KAVIO_FFMPEG_PATH: "/missing/ffmpeg" });
  assert.equal(edit.status, 0);
  assert.deepEqual(edit.workflows.render.blockers, ["renderer"]);
  const report = await doctor(t, ["--require", "render"], { KAVIO_FFMPEG_PATH: "" });
  assert.equal(report.status, 0);
  assert.ok(report.workflows.render.ready);
  assert.equal(report.checks.find(c => c.id === "mp4").evidence, "decoded-h264-aac");
  assert.equal(report.checks.find(c => c.id === "chromium").evidence, "captured-frame");
  assert.deepEqual(report.workflows.transcribe.blockers, ["python", "model"]);
  assert.deepEqual(report.workflows.native.blockers, ["native"]);
});

test("version-only binaries cannot certify export, and failed samples leave ingest usable", {
  skip: process.platform === "win32",
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "kavio-private-tools-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const renderer = join(dir, "renderer");
  const env = { PATH: dir, KAVIO_FFMPEG_PATH: renderer, KAVIO_CHROMIUM_PATH: join(dir, "missing") };
  async function shim(path, name, body) {
    await writeFile(path, `#!/bin/sh
if [ "$1" = "-version" ]; then echo "${name} version 7"; exit 0; fi
echo "private failure $0" >&2
${body}
`, { mode: 0o700 });
  }
  await shim(join(dir, "ffprobe"), "ffprobe", `echo '{"streams":[{"codec_name":"h264","nb_read_frames":"3"}]}'`);
  for (const [video, mux, code] of [
    [1, 0, "MP4_VIDEO_FAILED"], [0, 1, "MP4_MUX_FAILED"], [0, 0, "MP4_DECODE_FAILED"],
  ]) {
    await shim(renderer, "ffmpeg", "exit " + video);
    await shim(join(dir, "ffmpeg"), "ffmpeg", "exit " + mux);
    const report = await doctor(t, ["--require", "render-video"], env);
    assert.equal(report.status, 1);
    assert.equal(report.workflows.edit.ready, true);
    assert.deepEqual(report.workflows["render-video"].blockers, ["mp4"]);
    assert.deepEqual(report.workflows.render.blockers, ["mp4", "chromium"]);
    const check = report.checks.find(c => c.id === "mp4");
    assert.equal(check.code, code);
    assert.ok(check.hint);
    assert.ok(!JSON.stringify(report).includes(dir));
  }
});

test("doctor identifies unavailable sample storage independently of an encoder failure", {
  skip: process.env.KAVIO_EDITOR_E2E !== "1" || process.platform === "win32",
}, async t => {
  const report = await doctor(t, ["--require", "render-video"], {
    TMPDIR: process.execPath, KAVIO_CHROMIUM_PATH: "/missing/browser", KAVIO_FFMPEG_PATH: "",
  });
  assert.equal(report.status, 1);
  assert.equal(report.checks.find(c => c.id === "mp4").code, "MP4_TEMP_FAILED");
  assert.deepEqual(report.workflows["render-video"].blockers, ["mp4"]);
});

test("only explicit transcription readiness starts a bounded offline inference probe", {
  skip: process.platform === "win32",
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "kavio-speech-tools-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const python = join(dir, "python"), marker = join(dir, "started");
  const env = { PATH: dir, KAVIO_WHISPER_PYTHON: python, KAVIO_WHISPER_MODEL: dir,
    KAVIO_CHROMIUM_PATH: join(dir, "absent"), KAVIO_FFMPEG_PATH: join(dir, "absent") };
  const shim = async body => writeFile(python, `#!/bin/sh
: > "${marker}"
[ "$1" = -I ] && [ "$2" = -B ] && [ "$4" = --model ] && [ "$5" = "${dir}" ] && [ "$6" = --probe ] || exit 1
[ "$HF_HUB_OFFLINE" = 1 ] && [ "$HF_HUB_DISABLE_TELEMETRY" = 1 ] || exit 1
echo "private diagnostic $0" >&2
${body}
`, { mode: 0o700 });
  await writeFile(join(dir, "ffprobe"), '#!/bin/sh\necho "ffprobe version 7"\n', { mode: 0o700 });
  await shim("exit 1");
  const missing = await doctor(t, ["--require", "transcribe"], env);
  assert.deepEqual(missing.workflows.transcribe.blockers, ["model"]);
  for (const name of ["config.json","model.bin"]) await writeFile(join(dir, name), "stub");
  await doctor(t, ["--require", "edit"], env);
  assert.ok(!(await readdir(dir)).includes("started"));
  for (const body of ["exit 1", "echo '[]'", "echo '{\"probe\":\"offline-inference-v1\",\"version\":\"private\"}'",
    "printf '%20000s' x"]) {
    await shim(body);
    const report = await doctor(t, ["--require", "transcribe"], env);
    assert.equal(report.status, 1);
    assert.deepEqual(report.workflows.transcribe.blockers, ["inference"]);
    assert.ok(!JSON.stringify(report).includes(dir));
    assert.ok(!JSON.stringify(report).includes("private diagnostic"));
  }
  await shim(`echo '{"probe":"offline-inference-v1","version":"1.2.1"}'`);
  const report = await doctor(t, ["--require", "transcribe"], env);
  assert.equal(report.status, 0);
  assert.deepEqual(report.checks.find(c=>c.id==="inference"), {
    id:"inference",available:true,evidence:"offline-inference",version:"1.2.1",
  });
});
