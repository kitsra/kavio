import { tenFixture } from "./ten-fixture.mjs";
// CLI baseline only. Every run owns a new directory and an initially empty cache.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../bin/kavio.js", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "kavio-eval-"));
const file = name => join(cwd, name);
const load = name => JSON.parse(readFileSync(file(name), "utf8"));
const save = (name, data) => writeFileSync(file(name), JSON.stringify(data), { flag: "wx" });
const hash = name => createHash("sha256").update(readFileSync(file(name))).digest("hex");
const run = (binary, args) => execFileSync(binary, args, { cwd, timeout: 90000, stdio: "pipe" });
const ff = (...args) => run("ffmpeg", ["-nostdin", "-v", "error", "-xerror", ...args]);
const results = [];
let calls = 0;
function command(...args) {
  calls++;
  try {
    return JSON.parse(run(process.execPath, [cli, "--json", ...args]));
  } catch (error) {
    if (error.status === 1 && error.stdout?.length) return JSON.parse(error.stdout);
    throw error;
  }
}
function ok(...args) {
  const data = command(...args);
  assert.ok(data.ok, JSON.stringify(data.errors));
  return data;
}
function task(id, prompt, check) {
  const start = performance.now(), initial = calls;
  const row = { id, prompt, status: "passed" };
  try {
    const pending = check();
    if (pending) Object.assign(row, { status: "pending", pending });
  } catch (error) {
    row.status = "failed";
    row.error = error.message.replaceAll(cwd, "<fixture>").slice(0, 500);
    process.exitCode = 1;
  }
  results.push({ ...row, calls: calls - initial, elapsedMs: Math.round(performance.now() - start) });
}
const base = "cut/edit.json";
const inspect = path => ok("edit-inspect", path);
function apply(input, name, operations, revision = inspect(input).revision) {
  const request = name + ".request.json";
  save(request, { baseRevision: revision, operations });
  return command("edit-apply", input, "--ops", request, "--out", name);
}
function render(input, name, frames) {
  const data = ok("edit-render", input, "--out", name);
  assert.equal(data.frames, frames);
  const bytes = ff("-i", name, "-vf", "scale=1:1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "-");
  assert.equal(bytes.length, frames * 3);
  return { ...data, bytes };
}
try {
  const {audio,peak,pixels,words}=tenFixture(ff,save);
  const sources = () => ["a.mp4","b.mp4"].map(hash);
  const original = sources();
  task("01", "Ingest two recordings with supplied words.", () => {
    ok("edit", "a.mp4", "b.mp4", "--words", "a.json", "--words", "b.json", "--out", "cut");
    assert.deepEqual(load(base).words, words);
    assert.deepEqual(sources(), original);
    assert.equal(inspect(base).frames, 120);
  });
  const scene = i => inspect(base).scenes[i].id;
  task("02", "Trim the first half second and check sync.", () => {
    assert.ok(apply(base, "cut/trim.json", [{ op: "trim_scene", id: scene(0), start: 0.5, end: 2 }]).ok);
    const { bytes } = render("cut/trim.json", "trim.mp4", 105);
    assert.ok(bytes[0] > 200 && bytes[45 * 3 + 2] > 200);
    const samples = audio("trim.mp4");
    let i = 0;
    while (i < samples.length / 2 && Math.abs(samples.readInt16LE(i * 2)) < 500) i++;
    assert.ok(Math.abs(i / 8000 - 0.5) <= 1 / 30, "Audio marker at " + i / 8000);
  });
  task("03", "Move the silent blue recording first.", () => {
    assert.ok(apply(base, "cut/move.json", [{ op: "move_scene", id: scene(1), toIndex: 0 }]).ok);
    const { bytes } = render("cut/move.json", "move.mp4", 120);
    for (let frame = 0; frame < 120; frame++) assert.ok(bytes[frame * 3 + (frame < 60 ? 2 : 0)] > 200);
    const pcm = audio("move.mp4");
    assert.ok(peak(pcm, 0, 1.98) < 100 && peak(pcm, 3.2, 3.9) > 500);
  });
  task("04", "Correct Kay to Kai without changing timing.", () => {
    assert.ok(apply(base, "cut/name.json", [{ op: "correct_word", index: 0, word: "Kai" }]).ok);
    const expected = load(base);
    expected.words[0].word = "Kai";
    assert.deepEqual(load("cut/name.json"), expected);
    ok("captions", "cut/name.json", "--out", "name-composition.json");
    assert.ok(JSON.stringify(load("name-composition.json").layers).includes("Kai"));
    render("cut/name.json", "name.mp4", 120);
    assert.ok(pixels("name.mp4").some(v => v > 150));
  });
  task("05", "Remove only the hesitation.", () => {
    ok("edit", "a.mp4", "--words", "a.json", "--remove", "1", "--out", "filler");
    const { scenes } = inspect("filler/edit.json");
    assert.deepEqual(scenes.map(s => [s.start, s.end]), [[0, 0.8], [1.1, 2]]);
    const initial = ok("edit-history", base).head;
    save("remove.json", { generation: initial.generation, baseRevision: initial.revision,
      requestId: "remove-um", operations: [{ op: "remove_words", indexes: [1] }] });
    const commit = ok("edit-commit", base, "--ops", "remove.json");
    assert.equal(ok("edit-commit", base, "--ops", "remove.json").replayed, true);
    ok("edit-checkout", base, "--generation", "1", "--out", "cut/without-um.json");
    const revised = load("cut/without-um.json");
    assert.deepEqual(revised.scenes.slice(0, 2).map(s => [s.start, s.end]), [[0, 0.8], [1.1, 2]]);
    assert.deepEqual(revised.scenes[2], load(base).scenes[1]);
    assert.deepEqual(revised.removedWordIndexes, [1]);
    save("undo.json", { generation: 1, baseRevision: commit.head.revision, requestId: "restore-um", restoreGeneration: 0 });
    assert.equal(ok("edit-commit", base, "--ops", "undo.json").head.revision, initial.revision);
    return "Human review of natural speech join on permissioned footage";
  });
  task("06", "Disable captions without changing source audio.", () => {
    assert.ok(apply(base, "cut/off.json", [{ op: "set_captions", enabled: false }]).ok);
    render("cut/off.json", "off.mp4", 120);
    assert.ok(!pixels("off.mp4").some(v => v > 150));
    assert.deepEqual(audio("off.mp4"), audio("name.mp4"));
  });
  task("07", "Recover from a stale revision.", () => {
    const operations = [{ op: "set_captions", enabled: false }];
    const stale = apply("cut/name.json", "cut/stale.json", operations, inspect(base).revision);
    assert.equal(stale.errors[0].code, "STALE_REVISION");
    assert.ok(!existsSync(file("cut/stale.json")));
    assert.ok(apply("cut/name.json", "cut/retry.json", operations).ok);
  });
  task("08", "Reject the whole batch when a scene ID is unknown.", () => {
    const initial = hash(base);
    const result = apply(base, "cut/bad.json", [{ op: "set_captions", enabled: false },
      { op: "remove_scene", id: "absent" }]);
    assert.equal(result.errors[0].code, "INVALID_EDIT");
    assert.ok(!existsSync(file("cut/bad.json")));
    assert.equal(hash(base), initial);
  });
  task("09", "Detect and repair seeded text overflow.", () => {
    const doc = {
      version: "0.1", composition: { width: 640, height: 360, fps: 30, durationFrames: 60 },
      assets: {}, exports: [{ name: "cut", format: "mp4", width: 640, height: 360, fps: 30 }],
      layers: [{ id: "headline", type: "text", text: "Extremely wide heading", startFrame: 10,
        durationFrames: 20, style: { wrap: false, fontSize: 32 }, size: { width: 68, height: 70 },
        position: { x: 50, y: 50 }, anchor: "top-left" }],
    };
    const audit = name => {
      save(name, doc);
      const report = ok("audit", name, "--frames", "9,10,29,30");
      assert.deepEqual(report.sampledFrames, [9, 10, 29, 30]);
      return report;
    };
    const broken = audit("broken.json");
    assert.equal(broken.passed, false);
    assert.deepEqual(broken.issues.map(i => [i.code, i.element, i.startFrame]),
      [["TEXT_OVERFLOW", "headline", 10], ["TEXT_OVERFLOW", "headline", 29]]);
    doc.layers[0].size.width += Math.max(...broken.issues.map(i => i.overflowX)) + 4;
    assert.deepEqual(audit("repaired.json").issues, []);
    doc.layers[0].size.width = 68;
    doc.layers[0].text = "Hi";
    assert.deepEqual(audit("control.json").issues, []);
  });
  task("10", "Re-export a corrected name and reuse the unchanged scene.", () => {
    const initial = hash(base);
    rmSync(file("cut/.kavio-scenes"), { recursive: true, force: true });
    const before = render(base, "before.mp4", 120);
    assert.equal(before.rendered.length, 2);
    const after = render("cut/name.json", "after.mp4", 120);
    assert.deepEqual(after.reused, [scene(1)]);
    assert.deepEqual(after.rendered, [scene(0)]);
    assert.notDeepEqual(pixels("before.mp4"), pixels("after.mp4"));
    assert.deepEqual(sources(), original);
    assert.equal(hash(base), initial);
  });
  console.log(JSON.stringify({ version: 1, mode: "cli", cliVersion: JSON.parse(readFileSync(new URL("../../packages/cli/package.json", import.meta.url))).version, node: process.version, cpu: cpus()[0].model,
    platform: process.platform, ffmpeg: run("ffmpeg", ["-version"]).toString().split("\n")[0],
    cache: "empty at start and before task 10, otherwise shared", results }, null, 2));
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
