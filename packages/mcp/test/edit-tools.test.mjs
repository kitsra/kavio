import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { inspectEdit, planEdits, transcriptPage } from "@kitsra/kavio-render/editor";
import { createCatalog } from "../dist/catalog.js";
import { createServer } from "../dist/server.js";

const project = {
  version: 1, duration: 2, width: 320, height: 180, fps: 30, source: "../clip.mp4",
  audio: false, words: [{ word: "private", start: 0.1, end: 0.5 }, { word: "second", start: 1, end: 1.5 }],
  scenes: [{ id: "s1", start: 0, end: 2 }],
};
const baseRevision = inspectEdit(project).revision;
const request = { baseRevision, operations: [{ op: "trim_scene", id: "s1", start: 0.5, end: 1.5 }] };

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "kavio-edit-tools-"));
  const dir = join(root, "cut");
  await mkdir(dir);
  await writeFile(join(dir, "edit.json"), JSON.stringify(project));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  const server = createServer(createCatalog({ editRoot: root, ...options }));
  await Promise.all([client.connect(a), server.connect(b)]);
  t.after(async () => {
    await client.close();
    await server.close();
    await rm(root, { force: true, recursive: true });
  });
  async function call(name, args = {}, error = false) {
    const response = await client.callTool({ name, arguments: { project: "cut/edit.json", ...args } });
    assert.equal(response.isError ?? false, error, response.content[0].text);
    return JSON.parse(response.content[0].text);
  }
  return { call, dir, root };
}

test("SDK and MCP plan identical snapshots, paginate and recover from stale revisions", async t => {
  const { call, dir } = await fixture(t);
  const info = await call("inspect_edit");
  const at = await call("inspect_edit", {at:"00:00:01:03"});
  assert.deepEqual(at.position, {frame:33, timecode:"00:00:01:03", sceneIndex:0, sceneId:"s1", sceneFrame:33, sourceIndex:0, sourceFrame:33});
  assert.equal(at.revision, info.revision);
  await call("inspect_edit", {at:"60"}, true);
  await call("inspect_edit", {at:"00:00:00;04"}, true);
  assert.deepEqual(info, inspectEdit(project));
  assert.ok(!JSON.stringify(info).includes("private"));
  const first = await call("read_transcript", { baseRevision, limit: 1 });
  assert.deepEqual(first, transcriptPage(project, baseRevision, 0, 1));
  assert.equal(first.nextOffset, 1);
  assert.equal((await call("read_transcript", { baseRevision, offset: 1 })).nextOffset, null);
  await call("read_transcript", { baseRevision, limit: 101 }, true);
  const planned = planEdits(project, request);
  assert.deepEqual(await call("plan_edit", request), planned.summary);
  assert.deepEqual(await readdir(dir), ["edit.json"]);
  const saved = await call("apply_edit", { ...request, filename: "v2.json" });
  assert.deepEqual(saved, { ...planned.summary, filename: "v2.json" });
  assert.deepEqual(JSON.parse(await readFile(join(dir, "v2.json"), "utf8")), planned.project);
  const stale = await call("plan_edit", { ...request, project: "cut/v2.json" }, true);
  assert.equal(stale[0].code, "STALE_REVISION");
  await call("apply_edit", { ...request, filename: "v2.json" }, true);
});

test("root, file, argument and resource limits fail closed", async t => {
  const { call, dir, root } = await fixture(t);
  const disabled = createCatalog({ editRoot: "" }).tools.find(t => t.name === "inspect_edit");
  assert.equal((await disabled.handler({ project: "cut/edit.json" })).errors[0].code, "EDIT_ROOT_REQUIRED");
  await symlink(join(dir, "edit.json"), join(root, "alias.json"));
  for (const path of ["../edit.json", join(dir, "edit.json"), "alias.json", "cut/../cut/edit.json"])
    await call("inspect_edit", { project: path }, true);
  for (const filename of ["../outside.json", "x.mp4", "edit.json", "sub/file.json"])
    await call("apply_edit", { ...request, filename }, true);
  await call("plan_edit", { ...request, filename: "unexpected" }, true);
  await call("plan_edit", { baseRevision, operations: [{ op: "correct_word", index: 0, word: "a".repeat(132000) }] }, true);
  await writeFile(join(dir, "outside.json"), JSON.stringify({ ...project, source: "../../outside.mp4" }));
  const outside = await call("inspect_edit", { project: "cut/outside.json" });
  await call("render_edit", { project: "cut/outside.json", baseRevision: outside.revision, filename: "out.mp4" }, true);
  assert.deepEqual((await readdir(dir)).sort(), ["edit.json", "outside.json"]);
});

test("render an applied revision over MCP and decode exactly 30 frames", {
  skip: process.env.KAVIO_EDITOR_E2E !== "1"
}, async t => {
  const { call, dir, root } = await fixture(t);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=2",
    "-c:v", "libx264", join(root, "clip.mp4")]);
  const candidate = await call("plan_edit", { ...request, auditChanges: true });
  assert.deepEqual(candidate.audit.sampledFrames, candidate.review.frames);
  assert.ok(candidate.audit.sampledFrames.length > 0);
  assert.doesNotMatch(JSON.stringify(candidate), /private|clip\.mp4/);
  assert.deepEqual(await readdir(dir), ["edit.json"]);
  const { revision } = await call("apply_edit", { ...request, filename: "v2.json" });
  assert.equal(candidate.revision, revision);
  const args = { project: "cut/v2.json", baseRevision: revision, filename: "out.mp4" };
  const check = await call("audit_edit", { project: args.project, baseRevision: revision, frames: [0, 15, 29] });
  assert.deepEqual(check.sampledFrames, [0, 15, 29]);
  assert.equal(check.revision, revision);
  const {sourceDigest}=await call("identify_edit",{project:args.project,baseRevision:revision});
  const [mismatch]=await call("render_edit",{...args,expectedSourceDigest:"0".repeat(64)},true);
  assert.equal(mismatch.code,"SOURCE_MISMATCH");
  assert.ok(!JSON.stringify(mismatch).includes(root));
  assert.ok(!(await readdir(dir)).some(name=>name.endsWith(".mp4") || name.startsWith(".kavio-render-")));
  const rendered = await call("render_edit", {...args,expectedSourceDigest:sourceDigest});
  assert.equal(rendered.sourceDigest,sourceDigest);
  assert.equal(rendered.frames, 30);
  assert.match(rendered.sha256, /^[a-f0-9]{64}$/);
  const mastered = await call("render_edit", { ...args, filename: "level.mp4", targetLufs: -16, joinFadeMs: 5 });
  assert.equal(mastered.mix.silent, true);
  assert.equal(mastered.mix.reviewRequired, true);
  assert.equal(mastered.mix.diagnostics, undefined);
  await call("render_edit", { ...args, filename: "bad.mp4", targetLufs: -8 }, true);
  const verified = { ...args, expectedSha256: rendered.sha256 };
  const wrong = { ...args, expectedSha256: "0".repeat(64) };
  assert.match(JSON.stringify(await call("audit_edit_export", wrong, true)), /EXPORT_MISMATCH/);
  assert.match(JSON.stringify(await call("storyboard_edit", { ...wrong, folder: "wrong" }, true)), /EXPORT_MISMATCH/);
  const media = await call("audit_edit_export", verified);
  assert.equal(media.sha256, rendered.sha256);
  assert.equal(media.passed, true);
  assert.equal(media.peak, 0);
  await call("audit_edit_export", { ...args, filename: "../clip.mp4" }, true);
  const [unavailable]=await call("storyboard_edit",{...verified,folder:"board",frames:[0,rendered.frames]},true);
  assert.equal(unavailable.code,"FRAME_UNAVAILABLE");
  assert.equal(unavailable.path,"frames");
  assert.match(unavailable.message,/zero.*minus one/);
  assert.ok(!unavailable.message.includes(dir));
  const targeted = await call("storyboard_edit", { ...verified, folder: "targeted", frames: candidate.review.frames });
  assert.equal(targeted.sha256, rendered.sha256);
  assert.deepEqual(targeted.samples.map(sample => sample.frame), candidate.audit.sampledFrames);
  const board = await call("storyboard_edit", { ...verified, folder: "board" });
  assert.equal(board.sha256, rendered.sha256);
  assert.equal(JSON.parse(await readFile(join(dir, "board", "manifest.json"))).sha256, rendered.sha256);
  assert.deepEqual(board.samples.map(s => s.frame), [0, 15, 29]);
  assert.equal(board.samples[0].width, 320);
  await call("storyboard_edit", { ...args, folder: "../outside" }, true);
  const frames = execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", join(dir, "out.mp4"),
    "-vf", "scale=1:1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]);
  assert.equal(frames.length, 90);
  assert.deepEqual((await readdir(dir)).sort(), ["board", "edit.json", "level.mp4", "out.mp4", "targeted", "v2.json"]);
});

test("scene cache estimates follow repeated words and ignore pure reordering", () => {
  const cut = { ...project, scenes: [
    { id: "first", start: 0, end: 0.8 }, { id: "next", start: 1, end: 2 },
    { id: "repeat", start: 0.2, end: 0.6 },
  ] };
  const estimate = (...operations) => planEdits(cut, {
    baseRevision: inspectEdit(cut).revision, operations,
  }).summary.estimatedInvalidatedScenes;
  assert.deepEqual(estimate({ op: "move_scene", id: "next", toIndex: 0 }), []);
  assert.deepEqual(estimate({ op: "correct_word", index: 0, word: "changed" }), ["first", "repeat"]);
  assert.deepEqual(estimate({ op: "set_captions", enabled: false }), ["first", "next", "repeat"]);
});

test("MCP roll validates both edit handles and reports the affected scenes", async t => {
  const {call,dir} = await fixture(t);
  const two = {...project,scenes:[{id:"one",start:0,end:1},{id:"two",start:1,end:2}]};
  await writeFile(join(dir,"split.json"),JSON.stringify(two));
  const req = {baseRevision:inspectEdit(two).revision,operations:[{op:"roll_edit",id:"one",deltaFrames:5}]};
  assert.deepEqual(await call("plan_edit",{project:"cut/split.json",...req}),planEdits(two,req).summary);
  const failed = await call("plan_edit",{project:"cut/split.json",...req,operations:[{...req.operations[0],deltaFrames:30}]},true);
  assert.equal(failed[0].code,"INVALID_EDIT");
});

test("duplicating a scene cannot expand past the MCP frame budget", async t => {
  const { call, dir } = await fixture(t);
  const large = {...project,duration:4000,scenes:[{...project.scenes[0],end:4000}]};
  await writeFile(join(dir,"edit.json"),JSON.stringify(large));
  const result = await call("apply_edit",{filename:"large.json",baseRevision:inspectEdit(large).revision,
    operations:[{op:"duplicate_scene",id:"s1"}]},true);
  assert.match(JSON.stringify(result),/edit limits/);
  assert.deepEqual(await readdir(dir),["edit.json"]);
});

test("MCP plans frame-local source insertion, overwrite and range extraction in order", async t => {
  const {call} = await fixture(t);
  const part = {sourceIndex:0,inFrame:30,durationFrames:10,atFrame:15};
  const edits = {baseRevision,operations:[{op:"insert_source",...part},{op:"overwrite_source",...part,inFrame:20},
    {op:"extract_range",atFrame:30,durationFrames:10}]};
  assert.deepEqual(await call("plan_edit",edits),planEdits(project,edits).summary);
});

test("MCP commits, deduplicates and checks out an immutable history generation", async t => {
  const { call } = await fixture(t);
  const initial = await call("edit_history");
  assert.equal(initial.head.revision, baseRevision);
  const args = { ...request, generation: 0, requestId: "edit-1" };
  const saved = await call("commit_edit", args);
  assert.equal(saved.committed.generation, 1);
  assert.equal((await call("commit_edit", args)).replayed, true);
  assert.equal((await call("commit_edit", { ...args, requestId: "edit-2" }, true))[0].code, "STALE_REVISION");
  assert.equal((await call("commit_edit", { ...args, operations: [] }, true))[0].code, "REQUEST_CONFLICT");
  await call("checkout_edit", { generation: 1, filename: "../escape.json" }, true);
  const result = await call("checkout_edit", { generation: 1, filename: "saved.json" });
  assert.equal(result.revision, saved.head.revision);
  assert.equal((await call("inspect_edit", { project: "cut/saved.json" })).frames, 30);
  const undo = await call("commit_edit", { generation: 1, baseRevision: result.revision, requestId: "undo", restoreGeneration: 0 });
  assert.equal(undo.head.revision, baseRevision);
});

test("MCP word removal reports indices and invalidates affected scene fragments", async t => {
  const { call } = await fixture(t);
  const result = await call("plan_edit", { baseRevision, operations: [{ op: "remove_words", indexes: [0] }] });
  assert.deepEqual(result.diff.removedWords, [0]);
  assert.deepEqual(result.estimatedInvalidatedScenes, ["s1", "word-cut-1"]);
  assert.equal(result.frames, 48);
  assert.ok(!JSON.stringify(result).includes("private"));
});

test("search_transcript returns timestamped placements without returning words", async t => {
  const { call } = await fixture(t);
  const page = await call("search_transcript", { baseRevision, query: "PRIVATE second" });
  assert.deepEqual(page.matches[0].occurrences, [{ id: "s1", startFrame: 3, endFrame: 45 }]);
  assert.equal(page.matches[0].last, 1);
  assert.ok(!JSON.stringify(page).includes("private"));
  await call("search_transcript", { baseRevision, query: "private", limit: 101 }, true);
  await call("search_transcript", { baseRevision: "0".repeat(64), query: "private" }, true);
});

test("suggest_edits requires a current revision and keeps transcript text private", async t => {
  const { call, dir } = await fixture(t);
  const p = { ...project, audio: true, words: [{ word: "uh", start: 0.1, end: 0.4 }, project.words[1]] };
  await writeFile(join(dir, "talk.json"), JSON.stringify(p));
  const args = { project: "cut/talk.json", baseRevision: inspectEdit(p).revision };
  const page = await call("suggest_edits", args);
  assert.equal(page.reviewRequired, true);
  assert.equal(page.suggestions[0].kind, "filler");
  assert.ok(!JSON.stringify(page).includes("second"));
  await call("suggest_edits", { ...args, baseRevision }, true);
});

test("reframe_edit confines configuration files and preserves an existing portrait revision", async t => {
  const { call, dir, root } = await fixture(t);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=2",
    "-c:v", "libx264", join(root, "clip.mp4")]);
  await writeFile(join(dir, "framing.json"), JSON.stringify({ width: 90, height: 160,
    sources: [{ overrides: [{ start: 0, end: 2, x: 0.2, y: 0.5 }] }] }));
  const args = { baseRevision, filename: "portrait.json", config: "framing.json" };
  await call("reframe_edit", { ...args, config: "../outside.json" }, true);
  await call("reframe_edit", { ...args, analysis: "../outside.json" }, true);
  await call("reframe_edit", { ...args, filename: "../out.json" }, true);
  const summary = await call("reframe_edit", args);
  assert.equal(summary.decisions[0][0].reason, "manual");
  assert.equal((await call("inspect_edit", { project: "cut/portrait.json" })).revision, summary.revision);
  await call("reframe_edit", args, true);
});

test("brand and lower third planning use the same validated MCP and SDK request", async t => {
  const { call } = await fixture(t);
  const req = { baseRevision, operations: [
    { op: "set_brand", brand: { fontFamily: "sans-serif", captionScale: 1.2, captionColor: "#ffffff",
      highlightColor: "#22aa55", lowerColor: "#ffcc88", lowerBackground: "#110022" } },
    { op: "add_lower_third", id: "s1", frame: 3, durationFrames: 30, text: "Guest" },
  ] };
  assert.deepEqual(await call("plan_edit", req), planEdits(project, req).summary);
  req.operations[0].brand.captionColor = "red";
  await call("plan_edit", req, true);
});

test("bound planners expose operations only, preserve snapshots and recheck revision on every prediction", async t=>{
  const {createEditPlanner,toOpenAITools,toAnthropicTools,toGeminiTools} = await import("../dist/index.js");
  const {root,dir,call} = await fixture(t);
  const scope = {editRoot:root,project:"cut/edit.json",baseRevision};
  const planner = createEditPlanner(scope);
  scope.project = "other.json";
  const args = {operations:request.operations};
  for (const adapter of [toOpenAITools,toAnthropicTools,toGeminiTools]) {
    const serialized = JSON.stringify(adapter([planner]));
    assert.ok(serialized.includes("trim_scene"));
    for (const privateValue of [root,baseRevision,"cut/edit.json","private"]) assert.ok(!serialized.includes(privateValue));
  }
  assert.deepEqual(planner.inputSchema.required,["operations"]);
  assert.deepEqual(Object.keys(planner.inputSchema.properties),["operations"]);
  assert.deepEqual((await planner.handler(args)).data,await call("plan_edit",request));
  for (const extra of [{project:"other.json"},{baseRevision},{filename:"save.json"},{editRoot:root}])
    assert.equal((await planner.handler({...args,...extra})).errors[0].code,"INVALID_EDIT");
  assert.equal((await planner.handler({operations:[...args.operations,{op:"remove_scene",id:"missing"}]})).ok,false);
  assert.deepEqual(await readdir(dir),["edit.json"]);
  assert.deepEqual(JSON.parse(await readFile(join(dir,"edit.json"),"utf8")),project);
  await writeFile(join(dir,"edit.json"),JSON.stringify({...project,captions:false}));
  assert.equal((await planner.handler(args)).errors[0].code,"STALE_REVISION");
  assert.throws(()=>createEditPlanner({...scope,baseRevision:"bad"}),TypeError);
  for (const project of ["../other.json","/absolute.json","cut/../edit.json","take.mp4"])
    assert.throws(()=>createEditPlanner({...scope,project}),TypeError);
});

test("only the host can select a private scene cache outside the entire edit root",async t=>{
  const {root,dir,call}=await fixture(t);
  await writeFile(join(root,"clip.mp4"),"unused");
  const args={project:"cut/edit.json",baseRevision,filename:"denied.mp4"};
  const [inputError]=await call("render_edit",{...args,cache:"override"},true);
  assert.ok(["INVALID_EDIT","MCP_INPUT_INVALID"].includes(inputError.code));
  const other=await mkdtemp(join(tmpdir(),"kavio-cache-deny-"));
  t.after(()=>rm(other,{recursive:true,force:true}));
  const alias=join(other,"inside");
  await symlink(dir,alias,"dir");
  const shared=join(other,"shared");
  await mkdir(shared,{mode:0o755});
  for (const editCache of [root,dir,alias,"relative",shared]) {
    const tool=createCatalog({editRoot:root,editCache}).tools.find(t=>t.name==="render_edit");
    const result=await tool.handler(args);
    assert.equal(result.ok,false);
    assert.equal(result.errors[0].code,"INVALID_EDIT",editCache);
  }
  assert.deepEqual(await readdir(dir),["edit.json"]);
});

test("MCP cache opt-in reuses a scene across requests and isolates the default",{
  skip:process.env.KAVIO_EDITOR_E2E!=="1" || !process.getuid
},async t=>{
  const {root,call}=await fixture(t);
  const editCache=await mkdtemp(join(tmpdir(),"kavio-cache-test-"));
  t.after(()=>rm(editCache,{recursive:true,force:true}));
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=red:s=320x180:r=30:d=2","-c:v","libx264",join(root,"clip.mp4")]);
  const {revision}=await call("apply_edit",{filename:"plain.json",baseRevision,operations:[{op:"set_captions",enabled:false}]});
  const args={project:"cut/plain.json",baseRevision:revision};
  const tool=createCatalog({editRoot:root,editCache}).tools.find(t=>t.name==="render_edit");
  for (const [filename,reused] of [["first.mp4",[]],["second.mp4",["s1"]]]) {
    const response=await tool.handler({...args,filename});
    assert.equal(response.ok,true);
    assert.deepEqual(response.data.reused,reused);
    assert.ok(!JSON.stringify(response).includes(editCache));
  }
  assert.deepEqual((await call("render_edit",{...args,filename:"private.mp4"})).reused,[]);
});

test("independent audio clips round-trip through MCP revisions and survive picture edits", async t => {
  const { call, dir } = await fixture(t);
  await writeFile(join(dir, "edit.json"), JSON.stringify({...project, audio:true}));
  const {revision} = await call("inspect_edit");
  const clips = [{id:"voice",sourceIndex:0,startFrame:4,offsetFrames:2,durationFrames:24,pan:0.25,fadeOutFrames:5}];
  const operations = [{op:"set_audio_clips", clips}, {op:"split_scene",id:"s1",frame:12}];
  await call("apply_edit", {baseRevision:revision, operations, filename:"mix.json"});
  const saved = await call("inspect_edit", {project:"cut/mix.json"});
  assert.deepEqual(saved.audioClips, clips);
  assert.equal(saved.scenes.length, 2);
  await call("plan_edit", {baseRevision:revision, operations:[...operations,
    {op:"set_audio_clips",clips:[{...clips[0],startFrame:48}]}]}, true);
  assert.equal((await call("inspect_edit")).revision, revision);
});

test("MCP excerpt selection binds IDs to revision, phrases and padding without writing",async t=>{
  const {call,dir}=await fixture(t);
  const args={baseRevision,queries:["private"]};
  const first=await call("select_excerpts",args);
  assert.deepEqual(first.choices,[{choice:1,text:"private second"}]);
  assert.match(first.shortlistId,/^[a-f0-9]{64}$/);
  const next={...args,shortlistId:first.shortlistId,ids:[1]};
  const result=await call("select_excerpts",next);
  assert.equal(result.excerpts.length,1);
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.equal((await call("plan_edit",result.excerpts[0].request)).frames,48);
  for (const invalid of [{...next,queries:["second"]},{...next,paddingSeconds:0.2},
      {...next,ids:[2]},{...args,ids:[1]},{...args,shortlistId:first.shortlistId}]) {
    const [error]=await call("select_excerpts",invalid,true);
    assert.equal(error.code,"INVALID_EDIT");
    assert.ok(!error.message.includes("private"));
  }
  const [stale]=await call("select_excerpts",{...next,baseRevision:"f".repeat(64)},true);
  assert.equal(stale.code,"STALE_REVISION");
  assert.deepEqual(await readdir(dir),["edit.json"]);
});

test("MCP speaker excerpts verify sibling analysis, scope and media on both calls",async t=>{
  const {call,dir,root}=await fixture(t);
  const {createHash}=await import("node:crypto");
  const file=join(root,"clip.mp4");
  await writeFile(file,"same recording");
  const sha256=createHash("sha256").update("same recording").digest("hex");
  const row={sourceIndex:0,duration:2,sha256,speakers:{id:"review",version:"1",
    turns:[{speaker:"guest",start:0,end:1.6}]}};
  const save=()=>writeFile(join(dir,"report.json"),JSON.stringify({version:1,revision:baseRevision,recordings:[row]}));
  await save();
  const args={baseRevision,queries:["private"],analysis:"report.json",speaker:"guest",sourceIndex:0};
  const menu=await call("select_excerpts",args);
  assert.deepEqual(menu.choices,[{choice:1,text:"private second"}]);
  assert.doesNotMatch(JSON.stringify(menu),/guest|report.json/);
  const selected={...args,shortlistId:menu.shortlistId,ids:[1]};
  const result=await call("select_excerpts",selected);
  assert.equal((await call("plan_edit",result.excerpts[0].request)).frames,48);
  for (const change of [{speaker:undefined},{sourceIndex:undefined},{analysis:undefined},{analysis:"../report.json"}])
    await call("select_excerpts",{...args,...change},true);
  row.speakers.turns.push({speaker:"other",start:0.6,end:0.7});
  await save();
  assert.deepEqual((await call("select_excerpts",args)).choices,[]);
  assert.equal((await call("select_excerpts",selected,true))[0].code,"INVALID_EDIT");
  await writeFile(file,"changed recording");
  for (const input of [args,selected])
    assert.equal((await call("select_excerpts",input,true))[0].code,"STALE_REVISION");
});

test("MCP patches picture audio, preserves mute and restores a single field through shared history",async t=>{
  const {call,dir}=await fixture(t);
  const input={...project,audio:true};
  await writeFile(join(dir,"edit.json"),JSON.stringify(input));
  const {revision}=await call("inspect_edit");
  const controls={audioGain:0.6,audioMuted:true,audioPan:1,audioEnvelope:[{frame:0,value:0},{frame:60,value:1}]};
  const action={op:"set_scene_audio",id:"s1",controls};
  const args={baseRevision:revision,operations:[action]};
  const plan=await call("plan_edit",args);
  assert.deepEqual(plan,planEdits(input,args).summary);
  assert.deepEqual(plan.diff.sceneAudioChanged,["s1"]);
  const receipt=await call("commit_edit",{...args,requestId:"mix",generation:0});
  assert.equal(receipt.head.revision,plan.revision);
  const next=await call("commit_edit",{baseRevision:plan.revision,requestId:"clear-pan",generation:1,
    operations:[{...action,controls:{audioPan:null}}]});
  await call("checkout_edit",{generation:2,filename:"audio.json"});
  const checked=await call("inspect_edit",{project:"cut/audio.json"});
  assert.equal(checked.revision,next.head.revision);
  assert.equal(checked.scenes[0].audioPan,undefined);
  assert.equal(checked.scenes[0].audioMuted,true);
  assert.deepEqual(checked.scenes[0].audioEnvelope,controls.audioEnvelope);
  assert.equal((await call("inspect_edit")).revision,revision);
  await call("apply_edit",{...args,filename:"bad.json",operations:[{...action,controls:{audioPan:2}}]},true);
  assert.ok(!(await readdir(dir)).includes("bad.json"));
});

test("MCP journal limits are host-controlled and leave replay, history and branching available",async t=>{
  assert.throws(()=>createCatalog({editHistoryLimits:{maxHistoryBytes:-1}}),RangeError);
  const {call}=await fixture(t,{editHistoryLimits:{maxGenerations:1}});
  assert.deepEqual((await call("edit_history")).storage,{
    bytes:0,generations:0,maxGenerations:1,maxHistoryBytes:128*1024*1024});
  const args={...request,generation:0,requestId:"first"};
  const saved=await call("commit_edit",args);
  const {storage}=await call("edit_history");
  assert.ok(storage.bytes>0);
  assert.equal(storage.generations,1);
  const undo={baseRevision:saved.head.revision,generation:1,restoreGeneration:0,requestId:"undo"};
  const [failure]=await call("commit_edit",undo,true);
  assert.equal(failure.code,"HISTORY_LIMIT");
  assert.equal(failure.retryable,false);
  assert.match(failure.message,/fresh sibling/);
  await call("commit_edit",{...undo,maxGenerations:2},true);
  assert.equal((await call("commit_edit",args)).replayed,true);
  await call("checkout_edit",{generation:1,filename:"branch.json"});
  assert.equal((await call("edit_history",{project:"cut/branch.json"})).storage.generations,0);
  assert.deepEqual((await call("edit_history")).storage,storage);
});

test("MCP plans and saves a whole scene range at one sequence boundary",async t=>{
  const {call,dir}=await fixture(t);
  const batch={baseRevision,operations:[
    {op:"split_scene",id:"s1",frame:18},
    {op:"duplicate_scene",id:"s1",count:2,toIndex:0}
  ]};
  const predicted=planEdits(project,batch);
  assert.deepEqual(predicted.project.scenes.map(s=>s.id),["scene-copy-2","scene-copy-3","s1","scene-copy-1"]);
  assert.deepEqual(await call("plan_edit",batch),predicted.summary);
  await call("apply_edit",{...batch,filename:"pasted.json"});
  assert.deepEqual(JSON.parse(await readFile(join(dir,"pasted.json"),"utf8")),predicted.project);
});

test("bound scene choices reach every provider and constrain only operation IDs",async t=>{
  const {createEditPlanner,toOpenAITools,toAnthropicTools,toGeminiTools}=await import("../dist/index.js");
  const {root,dir}=await fixture(t);
  const scope={editRoot:root,project:"cut/edit.json",baseRevision};
  const sceneIds=["s1"];
  const planner=createEditPlanner({...scope,sceneIds});
  sceneIds.push("invented");
  const fields=planner.inputSchema.properties.operations.items.properties;
  assert.deepEqual(fields.id.enum,["s1"]);
  assert.equal(fields.text.enum,undefined);
  assert.equal(fields.clips.items.properties.id.enum,undefined);
  assert.equal(createEditPlanner(scope).inputSchema.properties.operations.items.properties.id.enum,undefined);
  for (const adapter of [toOpenAITools,toAnthropicTools,toGeminiTools]) {
    const serialized=JSON.stringify(adapter([planner]));
    assert.match(serialized,/"enum":\["s1"\]/);
    for(const value of [baseRevision,root,"cut/edit.json","private","invented"]) assert.ok(!serialized.includes(value));
  }
  assert.equal((await planner.handler({operations:request.operations})).ok,true);
  fields.id.enum.push("invented");
  const refused=await planner.handler({operations:[{...request.operations[0],id:"invented"}]});
  assert.match(refused.errors[0].message,/from this inspection/);
  assert.equal((await planner.handler({operations:[{op:"set_captions",enabled:false}]})).ok,true);
  for(const ids of [[],[""],["a","a"],[null],["x".repeat(129)],Array.from({length:101},(_,i)=>String(i))])
    assert.throws(()=>createEditPlanner({...scope,sceneIds:ids}),TypeError);
  assert.deepEqual(await readdir(dir),["edit.json"]);
});

test("word-cut review survives MCP preview, save and inspection without quoting speech",async t=>{
  const {call,dir}=await fixture(t);
  const p={...project,audio:true,words:[{word:"private",start:0.25,end:0.51},{word:"secret",start:0.52,end:0.83}],
    audioClips:[{id:"room",sourceIndex:0,startFrame:2,offsetFrames:6,durationFrames:15}]};
  await writeFile(join(dir,"edit.json"),JSON.stringify(p));
  const args={baseRevision:inspectEdit(p).revision,operations:[{op:"remove_words",indexes:[0]}]};
  const preview=await call("plan_edit",args);
  assert.deepEqual(preview.wordCutReview,{sharedWordCount:1,sharedWordIndexes:[1],replayCount:1,
    replays:[{lane:"audioClip",index:0,sourceIndex:0,startFrame:3,endFrame:12}]});
  const saved=await call("apply_edit",{...args,filename:"reviewed.json"});
  const checked=await call("inspect_edit",{project:"cut/reviewed.json"});
  for(const entry of [preview,saved,checked]) {
    assert.deepEqual(entry.wordCutReview,preview.wordCutReview);
    assert.doesNotMatch(JSON.stringify(entry),/private|secret|clip\.mp4/);
  }
});

test("inspect_edit resolves outgoing and incoming program frames and rejects ambiguous previews",async t=>{
  const {call,dir}=await fixture(t);
  const input={...project,scenes:[{id:"s1",start:0,end:1},{id:"s2",start:1,end:2}]};
  const source=JSON.stringify(input);
  await writeFile(join(dir,"edit.json"),source);
  const result=await call("inspect_edit",{cutAfter:"s1",deltaFrames:-3});
  assert.equal(result.revision,inspectEdit(input).revision);
  assert.equal(result.cut.outgoing.frame,26);
  assert.equal(result.cut.incoming.frame,27);
  assert.equal(result.cut.outgoing.sourceFrame,26);
  assert.equal(result.cut.incoming.sourceFrame,27);
  assert.equal(result.cut.incoming.sceneId,"s2");
  assert.ok(!JSON.stringify(result).includes("private"));
  for (const args of [{cutAfter:"s2"},{cutAfter:"s1",at:"0"},{deltaFrames:1},{cutAfter:"s1",deltaFrames:30}])
    await call("inspect_edit",args,true);
  assert.equal(await readFile(join(dir,"edit.json"),"utf8"),source);
});

test("plan_edit layout review is opt-in and rejects stale or out-of-root media without saving", async t => {
  const { call, dir, root } = await fixture(t);
  const plan = await call("plan_edit", request);
  assert.ok(plan.review.frames.length);
  assert.equal(plan.audit, undefined);
  const [stale] = await call("plan_edit", { ...request, baseRevision: "0".repeat(64), auditChanges: true }, true);
  assert.equal(stale.code, "STALE_REVISION");
  await call("plan_edit", { ...request, auditChanges: "false" }, true);
  await call("plan_edit", { ...request, auditChanges: true }, true);
  const outside = await mkdtemp(join(tmpdir(), "kavio-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "other.mp4"), "outside");
  await symlink(join(outside, "other.mp4"), join(root, "clip.mp4"));
  const errors = await call("plan_edit", { ...request, auditChanges: true }, true);
  assert.ok(!JSON.stringify(errors).includes(outside));
  assert.deepEqual(await readdir(dir), ["edit.json"]);
});

test("an agent can replan a duplicated lower third and recheck the same frames without saving", {
  skip: process.env.KAVIO_EDITOR_E2E !== "1"
}, async t => {
  const { call, dir, root } = await fixture(t);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=2",
    "-c:v", "libx264", join(root, "clip.mp4")]);
  const lower = { op: "add_lower_third", id: "s1", frame: 3, durationFrames: 23, text: "Secret" };
  const proposal = { baseRevision, operations: [lower, { ...lower }], auditChanges: true };
  const original = await readFile(join(dir, "edit.json"), "utf8");
  const checked = await call("plan_edit", proposal);
  assert.deepEqual(checked.suggestions, [{
    code: "DUPLICATE_LOWER_THIRD", keepOperationIndex: 0, omitOperationIndex: 1,
    element: "motion-0-0", otherElement: "motion-0-1"
  }]);
  assert.ok(checked.audit.issues.some(i => i.code === "TEXT_COLLISION" && i.startFrame >= 3 && i.startFrame < 26));
  assert.doesNotMatch(JSON.stringify(checked), /Secret|private|clip\.mp4/);
  const omit = checked.suggestions[0].omitOperationIndex;
  const fixed = await call("plan_edit", { ...proposal, operations: proposal.operations.filter((_, i) => i !== omit) });
  assert.equal(fixed.baseRevision, checked.baseRevision);
  assert.notEqual(fixed.revision, checked.revision);
  assert.deepEqual(fixed.audit.sampledFrames, checked.audit.sampledFrames);
  assert.deepEqual(fixed.suggestions, []);
  assert.ok(!fixed.audit.issues.some(i => i.code === "TEXT_COLLISION"));
  const ambiguous = await call("plan_edit", { ...proposal, operations: [lower, { ...lower, text: "Guest" }] });
  assert.ok(ambiguous.audit.issues.some(i => i.code === "TEXT_COLLISION"));
  assert.deepEqual(ambiguous.suggestions, []);
  assert.deepEqual(await readdir(dir), ["edit.json"]);
  assert.equal(await readFile(join(dir, "edit.json"), "utf8"), original);
});
