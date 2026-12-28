import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { editHistory, commitEdit, checkoutEdit, inspectEdit } from "@kitsra/kavio-render/editor";
import { runCli } from "./helpers/run-cli.mjs";

const project = {
  version: 1, duration: 3, width: 320, height: 180, fps: 30, source: "../recording.mp4",
  audio: false, words: [{ word: "private", start: 0.1, end: 0.5 }],
  scenes: [{ id: "s1", start: 0, end: 3 }],
};
const first = {
  generation: 0, baseRevision: inspectEdit(project).revision, requestId: "revise-1",
  operations: [{ op: "trim_scene", id: "s1", start: 0.5, end: 2 }],
};
async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-commits-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const file = join(cwd, "edit.json");
  await writeFile(file, JSON.stringify(project));
  const history = async () => join(cwd, (await readdir(cwd)).find(f => f.startsWith(".kavio-history-")));
  const cli = async (...args) => {
    const { stdout, status, stderr, signal } = await runCli([...args, "--json"], { cwd });
    assert.ok(stdout, JSON.stringify({ status, stderr, signal }));
    const data = JSON.parse(stdout);
    assert.equal(status, data.ok ? 0 : 1);
    return data;
  };
  return { file, cwd, cli, history };
}

test("independent CLI writers cannot both commit from the same head", async t => {
  const { cwd, cli, file } = await setup(t);
  const a = await cli("edit-history", "edit.json");
  assert.equal(a.head.generation, 0);
  assert.deepEqual(await readdir(cwd), ["edit.json"]);
  const requests = Array.from({ length: 5 }, (_, i) => ({ ...first, requestId: "writer-" + i }));
  for (const [i, request] of requests.entries()) await writeFile(join(cwd, i + ".json"), JSON.stringify(request));
  const results = await Promise.all(requests.map((_, i) => cli("edit-commit", "edit.json", "--ops", i + ".json")));
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.ok(results.filter(r => !r.ok).every(r => r.errors[0].code === "STALE_REVISION"));
  const winner = results.findIndex(r => r.ok);
  const retry = await cli("edit-commit", "edit.json", "--ops", winner + ".json");
  assert.ok(retry.replayed);
  assert.equal(retry.head.generation, 1);
  const checkout = await cli("edit-checkout", "edit.json", "--generation", "1", "--out", "copy.json");
  assert.equal(checkout.revision, retry.head.revision);
  assert.equal((await cli("edit-inspect", "copy.json")).frames, 45);
  assert.deepEqual(JSON.parse(await readFile(file)), project);
  assert.ok(!JSON.stringify(await editHistory(file)).includes("private"));
});

test("identical concurrent delivery, undo, redo, stale ABA, pagination and replay after later edits", async t => {
  const { file } = await setup(t);
  const results = await Promise.all(Array.from({ length: 8 }, () => commitEdit(file, first)));
  assert.equal(results.filter(r => !r.replayed).length, 1);
  const revision = results[0].head.revision;
  await assert.rejects(commitEdit(file, { ...first, operations: [{ op: "set_captions", enabled: false }] }),
    { code: "REQUEST_CONFLICT" });
  const undone = await commitEdit(file, { generation: 1, baseRevision: revision, requestId: "undo", restoreGeneration: 0 });
  assert.equal(undone.head.revision, first.baseRevision);
  await assert.rejects(commitEdit(file, { ...first, requestId: "old-head" }), { code: "STALE_REVISION" });
  const redo = await commitEdit(file, { generation: 2, baseRevision: first.baseRevision, requestId: "redo", restoreGeneration: 1 });
  assert.equal(redo.head.revision, revision);
  const replay = await commitEdit(file, { ...first,
    operations: [{ id: "s1", end: 2, start: 0.5, op: "trim_scene" }] });
  assert.equal(replay.committed.generation, 1);
  assert.equal(replay.head.generation, 3);
  const page = await editHistory(file, { limit: 2 });
  assert.deepEqual(page.entries.map(e => e.generation), [3, 2]);
  const prev = await editHistory(file, { before: page.nextBefore, limit: 2 });
  assert.deepEqual(prev.entries.map(e => e.generation), [1, 0]);
  assert.equal(prev.nextBefore, null);
});

test("invalid batches, interrupted staging and altered snapshots do not advance history", async t => {
  const { file, history, cwd } = await setup(t);
  await assert.rejects(commitEdit(file, { ...first, operations: [] }), { code: "INVALID_EDIT" });
  await assert.rejects(commitEdit(file, { ...first, restoreGeneration: 0 }), { code: "INVALID_EDIT" });
  assert.deepEqual(await readdir(cwd), ["edit.json"]);
  await commitEdit(file, first);
  const dir = await history();
  await mkdir(join(dir, ".pending-interrupted"));
  await writeFile(join(dir, ".pending-interrupted/project.json"), "{");
  assert.equal((await editHistory(file)).head.generation, 1);
  await assert.rejects(checkoutEdit(file, 1, file), { code: "EEXIST" });
  await assert.rejects(checkoutEdit(file, 4, join(cwd, "unknown.json")), { code: "INVALID_EDIT" });
  const copy = join(cwd, "branch.json");
  await checkoutEdit(file, 1, copy);
  await writeFile(copy, JSON.stringify(project));
  assert.equal((await editHistory(file)).inspection.frames, 45);
  await writeFile(join(dir, "00000001/project.json"), JSON.stringify(project));
  await assert.rejects(editHistory(file), { code: "HISTORY_INVALID" });
  await assert.rejects(commitEdit(file, first), { code: "HISTORY_INVALID" });
});

test("history refuses a symlinked storage directory", async t => {
  const { file, history, cwd } = await setup(t);
  await commitEdit(file, first);
  const dir = await history();
  await rm(dir, { recursive: true });
  await symlink(cwd, dir, "dir");
  await assert.rejects(commitEdit(file, first), { code: "HISTORY_INVALID" });
});

test("word cuts preserve identity, repeated source semantics and motion clocks across checkout and undo", async t => {
  const { file, cwd } = await setup(t);
  const { motionKit } = await import("../editor/motion.mjs");
  const scene = { id: "original", start: 0, end: 3 };
  const motion = [motionKit().make("title", scene, 30)];
  const source = { ...project, words: [
    { word: "um", start: 1, end: 1.4 }, { word: "uh", start: 1.2, end: 1.5 },
  ], scenes: [{ ...scene, motion }, { ...scene, id: "word-cut-1", motion }] };
  await writeFile(file, JSON.stringify(source));
  const result = await commitEdit(file, { ...first, baseRevision: inspectEdit(source).revision,
    operations: [{ op: "remove_words", indexes: [1, 0, 0] }] });
  const out = join(cwd, "repeated.json");
  await checkoutEdit(file, 1, out);
  const cut = JSON.parse(await readFile(out));
  assert.deepEqual(cut.scenes.map(s => [s.id, s.start, s.end]), [
    ["original", 0, 1], ["word-cut-2", 1.5, 3], ["word-cut-1", 0, 1], ["word-cut-3", 1.5, 3],
  ]);
  assert.deepEqual(cut.removedWordIndexes, [0, 1]);
  for (const part of cut.scenes) assert.deepEqual(part.motion, motion);
  await commitEdit(file, { generation: 1, baseRevision: result.head.revision, requestId: "undo", restoreGeneration: 0 });
  assert.equal((await editHistory(file)).head.revision, inspectEdit(source).revision);
  const branch = await commitEdit(out, { generation: 0, baseRevision: result.head.revision, requestId: "branch",
    operations: [{ op: "remove_scene", id: "original" }] });
  assert.equal(branch.head.generation, 1);
  assert.equal((await editHistory(file)).head.generation, 2);
});

test("word removal rejects missing, empty and destructive selections", async t => {
  const { file } = await setup(t);
  for (const indexes of [[], [-1], [1], [0.5], null])
    await assert.rejects(commitEdit(file, { ...first, operations: [{ op: "remove_words", indexes }] }),
      { code: "INVALID_EDIT" });
  await assert.rejects(commitEdit(file, { ...first, operations: [
    { op: "trim_scene", id: "s1", start: 0.1, end: 0.5 }, { op: "remove_words", indexes: [0] },
  ] }), /empty cut/);
  assert.equal((await editHistory(file)).head.generation, 0);
});

test("journal byte budget includes UTF-8 snapshots and receipts, with replay and checkout after exhaustion",async t=>{
  const {file,cwd,history}=await setup(t);
  const request={...first,operations:[{op:"correct_word",index:0,word:"東京🎞️"}]};
  const reference=await setup(t);
  await commitEdit(reference.file,request);
  const folder=join(await reference.history(),"00000001");
  const bytes=(await readFile(join(folder,"record.json"))).length+(await readFile(join(folder,"project.json"))).length;
  const tooSmall={maxHistoryBytes:bytes-1};
  await assert.rejects(commitEdit(file,request,tooSmall),{code:"HISTORY_LIMIT"});
  assert.deepEqual(await readdir(cwd),["edit.json"]);
  const exact={maxHistoryBytes:bytes,maxGenerations:5};
  const receipt=await commitEdit(file,request,exact);
  const dir=await history();
  await mkdir(join(dir,".pending-interrupted"));
  await writeFile(join(dir,".pending-interrupted/project.json"),"unpublished");
  assert.deepEqual((await editHistory(file,{},exact)).storage,{...exact,bytes,generations:1});
  assert.equal((await commitEdit(file,request,tooSmall)).replayed,true);
  await assert.rejects(commitEdit(file,{...request,operations:first.operations},tooSmall),{code:"REQUEST_CONFLICT"});
  const undo={generation:1,baseRevision:receipt.head.revision,requestId:"undo",restoreGeneration:0};
  await assert.rejects(commitEdit(file,undo,exact),{code:"HISTORY_LIMIT"});
  assert.equal((await editHistory(file)).head.generation,1);
  const branch=join(cwd,"branch.json");
  await checkoutEdit(file,1,branch,tooSmall);
  assert.equal((await editHistory(branch,{},exact)).storage.bytes,0);
  assert.equal(JSON.parse(await readFile(branch)).words[0].word,"東京🎞️");
  assert.deepEqual((await readdir(dir)).sort(),[".pending-interrupted","00000001"]);
});

test("one concurrent writer can claim the final generation, and a fresh sibling gets its own budget",async t=>{
  const {file,cwd}=await setup(t);
  for (const limit of [-1,0.5,NaN,Infinity])
    await assert.rejects(commitEdit(file,first,{maxGenerations:limit}),{code:"INVALID_EDIT"});
  const limits={maxGenerations:1};
  const results=await Promise.allSettled(Array.from({length:8},(_,i)=>
    commitEdit(file,{...first,requestId:"writer-"+i},limits)));
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  for (const result of results.filter(r=>r.status==="rejected")) assert.equal(result.reason.code,"STALE_REVISION");
  const {head}=await editHistory(file,{},limits);
  const request={generation:1,baseRevision:head.revision,requestId:"follow-up",operations:[{op:"set_captions",enabled:false}]};
  await assert.rejects(commitEdit(file,request,limits),{code:"HISTORY_LIMIT"});
  const branch=join(cwd,"branch.json");
  await checkoutEdit(file,1,branch,limits);
  assert.equal((await commitEdit(branch,{...request,generation:0},limits)).committed.generation,1);
  assert.deepEqual((await editHistory(file)).head,head);
});
