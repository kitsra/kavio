import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { analyzeEdit, inspectEdit, rttmProvider, searchEdit } from "@kitsra/kavio-render/editor";
import { runCli } from "./helpers/run-cli.mjs";

const source = { source: "take.mp4", audio: false, duration: 2 };
const words = [
  { word: "Café,", start: 0.1, end: 0.3 }, { word: "42!", start: 0.4, end: 0.6 },
  { word: "CAFÉ", start: 1.2, end: 1.4 }, { word: "42", start: 1.5, end: 1.8 },
];
const project = { version: 1, ...source, width: 320, height: 180, fps: 30, words,
  scenes: [{ id: "s1", start: 0, end: 1 }, { id: "s2", start: 0, end: 1 }] };
const revision = inspectEdit(project).revision;
const rttm = "SPEAKER take 1 0 0.5 <NA> <NA> one <NA> <NA>\nSPEAKER take 1 0.2 0.7 <NA> <NA> two <NA> <NA>";
async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-analysis-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const file = join(cwd, source.source);
  const generate = (second = "white") => execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i",
    "color=black:s=320x180:r=30:d=1[a];color=" + second + ":s=320x180:r=30:d=1[b];[a][b]concat=n=2:v=1:a=0", file]);
  generate();
  await writeFile(join(cwd, "edit.json"), JSON.stringify(project));
  await writeFile(join(cwd, "turns.rttm"), rttm);
  return { cwd, file, cache: join(cwd, ".kavio-analysis"), generate };
}

test("phrase lookup uses source indices, preserves repeated placements and paginates removed words", () => {
  const page = searchEdit(project, revision, "cafe\u0301 42", { limit: 1 });
  assert.equal(page.nextOffset, 2);
  assert.deepEqual(page.matches[0], { first: 0, last: 1, start: 0.1, end: 0.6, sourceIndex: 0, speakers: [],
    occurrences: [{ id: "s1", startFrame: 3, endFrame: 18 }, { id: "s2", startFrame: 33, endFrame: 48 }] });
  const next = searchEdit(project, revision, "CAFÉ 42", { offset: page.nextOffset });
  assert.equal(next.nextOffset, null);
  assert.deepEqual(next.matches[0].occurrences, []);
  assert.throws(() => searchEdit(project, "old", "word"), { code: "STALE_REVISION" });
  assert.throws(() => searchEdit(project, revision, "?!"));
  assert.throws(() => searchEdit(project, revision, "word", { speaker: "one" }));
  const multi = { ...project, version: 2, duration: 4, sources: [{ ...source, offset: 0 }, { ...source, offset: 2 }],
    scenes: [{ id: "b", start: 2, end: 4, sourceIndex: 1 }],
    words: [...words, { word: "more", start: 2.5, end: 2.7 }] };
  const id = inspectEdit(multi).revision;
  assert.deepEqual(searchEdit(multi, id, "42 more").matches, []);
  assert.equal(searchEdit(multi, id, "more", { offset: 4 }).matches[0].start, 0.5);
});

test("shot timestamps and overlapping speakers survive the CLI round trip without disclosing transcript text", async t => {
  const { cwd } = await fixture(t);
  const cli = async (...args) => {
    const { stdout, status, stderr } = await runCli([...args, "--json"], { cwd });
    assert.equal(status, 0, stdout + stderr);
    return JSON.parse(stdout);
  };
  await cli("edit-analyze", "edit.json", "--rttm", "turns.rttm", "--out", "analysis.json");
  const report = JSON.parse(await readFile(join(cwd, "analysis.json"), "utf8"));
  assert.equal(report.recordings[0].cuts.length, 1);
  assert.equal(report.recordings[0].cuts[0].time, 1);
  assert.equal(report.recordings[0].speakers.turns.length, 2);
  const results = await cli("edit-search", "edit.json", "--query", "café", "--revision", revision,
    "--analysis", "analysis.json", "--speaker", "two");
  assert.equal(results.matches.length, 1);
  assert.deepEqual(results.matches[0].speakers, ["one", "two"]);
  assert.doesNotMatch(JSON.stringify([results, report]), /caf|take\.mp4/i);
  assert.throws(() => searchEdit(project, revision, "42", { analysis: { ...report, revision: "old" } }),
    { code: "STALE_REVISION" });
});

test("independent content caches invalidate for model, detector and byte changes and reject corruption", async t => {
  const { file, cache, generate } = await fixture(t);
  let calls = 0;
  const provider = { id: "test", version: "1", async diarize() { calls++; return []; } };
  const run = (p = project, threshold = 0.3) => analyzeEdit(p, [file], cache, { providers: [provider], threshold })
    .then(r => r.recordings[0]);
  assert.equal((await run()).reused, false);
  assert.equal((await run({ ...project, words: [] })).speakers.reused, true);
  assert.equal(calls, 1);
  provider.version = "2";
  const updated = await run();
  assert.equal(updated.reused, true);
  assert.equal(updated.speakers.reused, false);
  const adjusted = await run(project, 0.5);
  assert.equal(adjusted.reused, false);
  assert.equal(adjusted.speakers.reused, true);
  generate("black");
  const replaced = await run();
  assert.equal(replaced.reused, false);
  assert.deepEqual(replaced.cuts, []);
  assert.equal(calls, 3);
  assert.throws(() => rttmProvider(rttm + "\nSPEAKER other 1 0 0.5 <NA> <NA> one <NA> <NA>"));
  await assert.rejects(analyzeEdit(project, [file], cache, { providers: [rttmProvider(rttm.replace("0.5", "5"))] }), /turn outside/);
  for (const name of await readdir(cache)) await writeFile(join(cache, name), "{}");
  await assert.rejects(run(), /Corrupt analysis/);
});

test("isolated speaker channels preserve overlap and silence within one 20 ms window", async t => {
  const { cwd, file } = await fixture(t);
  const stereo = join(cwd, "stereo.mov");
  execFileSync("ffmpeg", ["-v", "error", "-i", file, "-f", "lavfi", "-i",
    "aevalsrc=if(between(t\\,0.2\\,1.0)\\,0.2*sin(900*t)\\,0)|if(between(t\\,0.8\\,1.6)\\,0.2*sin(1100*t)\\,0):s=16000:d=2",
    "-c:v", "copy", "-c:a", "pcm_s16le", stereo]);
  await writeFile(join(cwd, "stereo.json"), JSON.stringify({ ...project, source: "stereo.mov", audio: true }));
  const analyze = labels => runCli(["edit-analyze", "stereo.json", "--channels", labels, "--json"], { cwd });
  const result = await analyze("host,guest");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const { turns } = JSON.parse(result.stdout).recordings[0].speakers;
  assert.deepEqual(turns.map(t => t.speaker), ["host", "guest"]);
  for (const [i, start] of [0.2, 0.8].entries()) {
    assert.ok(Math.abs(turns[i].start - start) < 0.021);
    assert.ok(Math.abs(turns[i].end - start - 0.8) < 0.021);
  }
  assert.equal((await analyze("host")).status, 1);
  assert.equal((await analyze("host,host")).status, 1);
});

test("analysis scores include overlap, missed speech, false alarms, wrong labels and retrieval errors", async () => {
  const { scoreAnalysis } = await import("../../../benchmarks/agent-editing/score-analysis.mjs");
  const report = { revision, version: 1, recordings: [{ sourceIndex: 0, duration: 2, speakers: { turns: [
    { start: 0, end: 0.5, speaker: "a" }, { start: 0.5, end: 1.5, speaker: "b" },
  ] } }] };
  const scores = scoreAnalysis(project, report, { turns: [[
    { start: 0, end: 1, speaker: "a" }, { start: 0, end: 0.5, speaker: "b" },
  ]], queries: [{ query: "café", spans: [[0, 0]] }, { query: "absent", spans: [[2, 2]] }] });
  assert.deepEqual(scores.speech, { referenceSeconds: 1.5, missed: 0.5, falseAlarm: 0.5, confusion: 0.5, errorRate: 1 });
  assert.deepEqual(scores.retrieval, { expected: 2, found: 2, correct: 1, precision: 0.5, recall: 0.5 });
  assert.doesNotMatch(JSON.stringify(scores), /café|absent/);
});

test("speaker filtering matches exhaustive half-open overlap across nested turns and pages",()=>{
  const text = Array.from({length:200},(_,i)=>({word:"yes",start:i/100,end:(i+1)/100}));
  const cut = {...project, words:text};
  const rev = inspectEdit(cut).revision;
  const turns = [
    {start:0.25,end:0.7,speaker:"host"},
    {start:0.3,end:0.31,speaker:"host"},
    {start:0.5,end:0.8,speaker:"guest"},
    {start:0.7,end:0.92,speaker:"host"},
    {start:1.75,end:1.951,speaker:"host"},
  ];
  const analysis = {version:1,revision:rev,recordings:[{duration:2,sourceIndex:0,speakers:{turns}}]};
  for (const speaker of ["host","guest","missing"]) {
    const expected = text.flatMap(({start,end},i)=>
      turns.some(t=>t.speaker===speaker && start<t.end && end>t.start) ? [i] : []);
    const found = [];
    let offset = 0;
    while (offset !== null) {
      const page = searchEdit(cut,rev,"yes",{speaker,analysis,offset,limit:7});
      found.push(...page.matches.map(match=>match.first));
      assert.ok(page.nextOffset === null || page.nextOffset > offset);
      offset = page.nextOffset;
    }
    assert.deepEqual(found,expected);
  }
});

test("search previews cover every word frame on the compiled recording clock",()=>{
  const cut={...project,fps:24,scenes:[{id:"tie",start:1/48,end:1.75},{id:"repeat",start:0,end:2}],
    words:[{word:"Keep.",start:0.25,end:0.75},{word:"Short.",start:1.001,end:1.01}]};
  const rev=inspectEdit(cut).revision;
  assert.deepEqual(searchEdit(cut,rev,"keep").matches[0].occurrences,[
    {id:"tie",startFrame:5,endFrame:17},{id:"repeat",startFrame:48,endFrame:60}
  ]);
  assert.deepEqual(searchEdit(cut,rev,"short").matches[0].occurrences,[
    {id:"tie",startFrame:23,endFrame:24},{id:"repeat",startFrame:66,endFrame:67}
  ]);
  cut.scenes=[{id:"clipped",start:0.03,end:1.03}];
  cut.words=[{word:"Edge.",start:0.031,end:0.25}];
  assert.deepEqual(searchEdit(cut,inspectEdit(cut).revision,"edge").matches[0].occurrences,[]);
});
