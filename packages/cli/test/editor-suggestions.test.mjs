import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitEdit, inspectEdit, planEdits, suggestEdits } from "@kitsra/kavio-render/editor";
import { runCli } from "./helpers/run-cli.mjs";

const project = {
  version: 1, duration: 4, width: 320, height: 180, fps: 30, source: "talk.mp4", audio: true,
  scenes: [{ id: "first", start: 0, end: 4 }, { id: "repeat", start: 0, end: 4 }],
  words: [{ word: "Mara", start: 0.1, end: 0.5 }, { word: "Um,", start: 0.61, end: 0.91 },
    { word: "42", start: 2.4, end: 2.8 }, { word: "units", start: 2.8, end: 3.2 }],
};
const baseRevision = inspectEdit(project).revision;

test("reviewed pause and filler suggestions preserve neighboring words, can target one occurrence and undo", async t => {
  const root = await mkdtemp(join(tmpdir(), "kavio-suggest-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "edit.json");
  await writeFile(file, JSON.stringify(project));
  const result = await runCli(["edit-suggest", file, "--revision", baseRevision, "--json"]);
  assert.equal(result.status, 0, result.stdout);
  const { command, ok, ...page } = JSON.parse(result.stdout);
  assert.deepEqual(page, suggestEdits(project, baseRevision));
  assert.equal(page.reviewRequired, true);
  assert.doesNotMatch(result.stdout, /Mara|units|talk.mp4/);
  assert.deepEqual(page.suggestions.map(s => s.kind), ["pause", "filler", "pause", "filler"]);
  const operations = page.suggestions.map(s => s.operation);
  assert.deepEqual(operations.map(op => op.atFrame), [152, 139, 32, 19]);
  const plan = planEdits(project, { baseRevision, operations });
  assert.equal(plan.summary.frames, 240 - 2 * (35 + 8));
  assert.deepEqual(plan.project.words, project.words);
  const one = planEdits(project, { baseRevision, operations: operations.slice(0, 2) });
  assert.deepEqual(one.project.scenes[0], project.scenes[0]);
  const applied = await commitEdit(file, { baseRevision, operations, generation: 0, requestId: "review" });
  assert.equal(applied.head.revision, plan.summary.revision);
  const undo = await commitEdit(file, { baseRevision: applied.head.revision, generation: 1, requestId: "restore", restoreGeneration: 0 });
  assert.equal(undo.head.revision, baseRevision);
});

test("suggestions skip overlap, missing audio and short gaps, reject stale inputs and bound results", () => {
  const suggest = p => suggestEdits(p, inspectEdit(p).revision).suggestions;
  assert.deepEqual(suggest({ ...project, audio: false }), []);
  assert.deepEqual(suggest({ ...project, words: [] }), []);
  const overlap = { ...project, words: [...project.words, { word: "name", start: 0.3, end: 2.6 }] };
  assert.deepEqual(suggest(overlap), []);
  assert.throws(() => suggestEdits(project, "old"), { code: "STALE_REVISION" });
  assert.throws(() => suggestEdits(project, baseRevision, { fillers: ["42"] }));
  assert.throws(() => suggestEdits(project, baseRevision, { minPause: 0.1 }));
  const page = suggestEdits(project, baseRevision, { fillers: [], limit: 1 });
  assert.equal(page.truncated, true);
  assert.equal(page.suggestions.length, 1);
  assert.equal(page.suggestions[0].kind, "pause");
});
