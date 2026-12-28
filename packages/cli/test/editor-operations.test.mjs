import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyEdits, editDiff, inspectEdit } from "../editor/operations.mjs";
import { composition, execute, probe } from "../editor/project.mjs";
import { runCli } from "./helpers/run-cli.mjs";

const project = {
  version: 2, width: 640, height: 360, duration: 5, fps: 30,
  sources: [
    { source: "a.mp4", offset: 0, duration: 2, audio: true },
    { source: "b.mp4", offset: 2, duration: 3, audio: false },
  ],
  words: [{ word: "private", start: 3, end: 3.2 }],
  scenes: [
    { id: "a", start: 0, end: 1, sourceIndex: 0 },
    { id: "b", start: 1, end: 2, sourceIndex: 0 },
    { id: "c", start: 2, end: 5, sourceIndex: 1 },
  ],
};
const baseRevision = inspectEdit(project).revision;
const trim = { op: "trim_scene", id: "c", start: 2.5, end: 4.5 };

test("multi-source operations preserve source offsets, word timing and the original snapshot", () => {
  const request = { baseRevision, operations: [
    trim, { op: "move_scene", id: "c", toIndex: 0 }, { op: "remove_scene", id: "a" },
    { op: "correct_word", index: 0, word: "corrected" }, { op: "set_captions", enabled: false },
  ] };
  const next = applyEdits(project, request);
  assert.deepEqual(next, applyEdits(project, request));
  assert.equal(inspectEdit(project).revision, baseRevision);
  assert.equal(inspectEdit(next).frames, 90);
  assert.deepEqual(editDiff(project, next), {
    trimmed: [{ id: "c", from: [2, 5], to: [2.5, 4.5] }], removed: ["a"],
    correctedWords: [0], reordered: true, captionsChanged: true,
  });
  assert.deepEqual(next.scenes.map(s => s.id), ["c", "b"]);
  assert.deepEqual(next.words[0], { word: "corrected", start: 3, end: 3.2 });
  const doc = composition(next, ["a.mp4", "b.mp4"]);
  assert.equal(doc.layers[0].offsetFrames, 15);
  assert.equal(doc.audio[0].startFrame, 60);
  assert.equal(doc.layers.some(layer => layer.type === "caption"), false);
  assert.throws(() => applyEdits(next, request), { code: "STALE_REVISION" });
});

test("reject malformed operations and partial results", () => {
  for (const action of [
    null, { ...trim, start: 2 }, { ...trim, end: 2.501 }, { ...trim, extra: true },
    { ...trim, id: "missing" }, { op: "unknown", id: "a" },
    { op: "move_scene", id: "a", toIndex: 3 }, { op: "set_captions", enabled: 1 },
    { op: "correct_word", index: -1, word: "x" },
  ]) {
    assert.throws(() => applyEdits(project, { baseRevision, operations: [trim, action] }), /operations\[1\]/);
    assert.equal(inspectEdit(project).revision, baseRevision);
  }
  for (const operations of [[], Array(101).fill(trim), ["a","b","c"].map(id => ({ op: "remove_scene", id }))])
    assert.throws(() => applyEdits(project, { baseRevision, operations }), { code: "INVALID_EDIT" });
});

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-ops-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return { cwd, cli: async (...args) => {
    const result = await runCli([...args, "--json"], { cwd });
    const data = JSON.parse(result.stdout);
    assert.equal(result.status, data.ok ? 0 : 1);
    return data;
  } };
}

test("CLI dry run predicts saved revision, refuses stale edits, bad paths and overwrites", async t => {
  const { cwd, cli } = await fixture(t);
  const original = JSON.stringify(project);
  await writeFile(join(cwd, "edit.json"), original);
  const info = await cli("edit-inspect", "edit.json");
  const atCut = await cli("edit-inspect", "edit.json", "--at", "00:00:02:00");
  assert.deepEqual(atCut.position, {frame:60, timecode:"00:00:02:00", sceneIndex:2, sceneId:"c", sceneFrame:0, sourceIndex:1, sourceFrame:0});
  assert.equal(atCut.revision, info.revision);
  assert.equal((await cli("edit-inspect", "edit.json", "--at", "59")).position.sourceFrame,59);
  assert.equal(info.revision, baseRevision);
  assert.ok(!JSON.stringify(info).includes("private"));
  const page = await cli("edit-transcript", "edit.json", "--revision", info.revision, "--limit", "1");
  assert.deepEqual(page.words, [{ index: 0, ...project.words[0] }]);
  assert.equal(page.nextOffset, null);
  const stale = await cli("edit-transcript", "edit.json", "--revision", "old");
  assert.equal(stale.errors[0].code, "STALE_REVISION");
  const request = operations => writeFile(join(cwd, "ops.json"), JSON.stringify({ baseRevision, operations }));
  const apply = (input, ...args) => cli("edit-apply", input, "--ops", "ops.json", ...args);
  await request([trim, null]);
  assert.equal((await apply("edit.json", "--out", "new.json")).errors[0].code, "INVALID_EDIT");
  await request([trim]);
  const preview = await apply("edit.json", "--dry-run");
  assert.equal(preview.frames, 120);
  for (const args of [[], ["--out", "../outside.json"], ["--out", "edit.json"], ["--dry-run", "--out", "new.json"]])
    assert.equal((await apply("edit.json", ...args)).ok, false);
  assert.deepEqual((await readdir(cwd)).sort(), ["edit.json", "ops.json"]);
  const saved = await apply("edit.json", "--out", "new.json");
  assert.deepEqual(saved.diff, preview.diff);
  assert.equal(saved.diff.reordered, false);
  assert.equal(saved.revision, preview.revision);
  assert.equal((await cli("edit-inspect", "new.json")).revision, saved.revision);
  assert.equal((await apply("new.json", "--dry-run")).errors[0].code, "STALE_REVISION");
  assert.equal(await readFile(join(cwd, "edit.json"), "utf8"), original);
});

test("recording to revision to decoded MP4", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
  const { cwd, cli } = await fixture(t);
  await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=2",
    "-c:v", "libx264", join(cwd, "take.mp4")]);
  assert.equal((await cli("edit", "take.mp4", "--no-speech", "--out", "cut")).ok, true);
  const info = await cli("edit-inspect", "cut/edit.json");
  await writeFile(join(cwd, "ops.json"), JSON.stringify({ baseRevision: info.revision,
    operations: [{ ...trim, id: info.scenes[0].id, start: 0.5, end: 1.5 }] }));
  const edit = await cli("edit-apply", "cut/edit.json", "--ops", "ops.json", "--out", "cut/new.json");
  assert.equal(edit.frames, 30);
  const render = await cli("edit-render", "cut/new.json", "--out", "out.mp4");
  assert.ok(render.ok, JSON.stringify(render.errors));
  const output = join(cwd, "out.mp4");
  assert.equal((await probe(output)).frames, 30);
  await execute("ffmpeg", ["-v", "error", "-xerror", "-i", output, "-f", "null", "-"]);
});

test("CLI independent audio edits preview and save the same mix while protecting the original", async t => {
  const {cwd,cli}=await fixture(t);
  const clips=[{id:"bed",sourceIndex:0,startFrame:20,offsetFrames:2,durationFrames:36,pan:-0.3,fadeInFrames:4}];
  await writeFile(join(cwd,"edit.json"),JSON.stringify(project));
  const request = {baseRevision, operations:[{op:"set_audio_clips",clips}]};
  await writeFile(join(cwd,"mix.json"),JSON.stringify(request));
  const args=["edit-apply","edit.json","--ops","mix.json"];
  const plan=await cli(...args,"--dry-run");
  assert.equal(plan.diff.audioClipsChanged,true);
  const saved=await cli(...args,"--out","v2.json");
  assert.equal(saved.revision,plan.revision);
  assert.deepEqual((await cli("edit-inspect","v2.json")).audioClips,clips);
  assert.equal((await cli("edit-inspect","edit.json")).revision,baseRevision);
  clips[0].sourceIndex=1;
  await writeFile(join(cwd,"mix.json"),JSON.stringify(request));
  assert.equal((await cli(...args,"--out","invalid.json")).ok,false);
  assert.ok(!(await readdir(cwd)).includes("invalid.json"));
});

test("edit-inspect shows both proposed cut pictures for a signed roll without saving", async t=>{
  const {cwd,cli}=await fixture(t);
  const original=JSON.stringify(project);
  await writeFile(join(cwd,"edit.json"),original);
  for(const delta of [-2,0,4]){
    const result=await cli("edit-inspect","edit.json","--cut-after","a","--delta-frames",String(delta));
    assert.equal(result.revision,baseRevision,JSON.stringify(result.errors));
    assert.equal(result.cut.outgoing.sourceFrame,29+delta);
    assert.equal(result.cut.incoming.sourceFrame,30+delta);
    assert.equal(result.cut.deltaFrames,delta);
    assert.ok(!JSON.stringify(result).includes("private"));
  }
  for(const args of [["--cut-after","c"],["--cut-after","a","--at","0"],["--delta-frames","1"],
    ["--cut-after","a","--delta-frames","1.5"]]){
    assert.equal((await cli("edit-inspect","edit.json",...args)).ok,false);
  }
  assert.equal(await readFile(join(cwd,"edit.json"),"utf8"),original);
});

test("audited dry run checks the candidate, preserves the source and rejects output flags", async t => {
  const { cwd, cli } = await fixture(t);
  const request = { baseRevision, operations: [trim] };
  await writeFile(join(cwd, "edit.json"), JSON.stringify(project));
  await writeFile(join(cwd, "ops.json"), JSON.stringify(request));
  const args = ["edit-apply", "edit.json", "--ops", "ops.json"];
  const plan = await cli(...args, "--dry-run");
  assert.ok(plan.review.frames.length > 0);
  assert.equal(plan.audit, undefined);
  const checked = await cli(...args, "--dry-run", "--audit-changes");
  assert.equal(checked.revision, plan.revision);
  assert.deepEqual(checked.review, plan.review);
  assert.equal(checked.audit.passed, false);
  assert.equal(checked.audit.issues[0].code, "MEDIA_MISSING");
  assert.doesNotMatch(JSON.stringify(checked), /private|a\.mp4|b\.mp4/);
  assert.equal((await cli(...args, "--audit-changes", "--out", "new.json")).ok, false);
  assert.deepEqual((await readdir(cwd)).sort(), ["edit.json", "ops.json"]);
  assert.deepEqual(JSON.parse(await readFile(join(cwd, "edit.json"), "utf8")), project);
});

test("an empty final diff yields no visual claim or media reads", async () => {
  const { reviewEdits } = await import("@kitsra/kavio-render/editor");
  const checked = await reviewEdits(project, { baseRevision, operations: [
    { op: "correct_word", index: 0, word: "changed" },
    { op: "correct_word", index: 0, word: "private" }
  ] });
  assert.equal(checked.revision, baseRevision);
  assert.deepEqual(checked.review, { frames: [], totalCandidates: 0, truncated: false });
  assert.equal(checked.audit, null);
  assert.deepEqual(checked.suggestions, []);
});
