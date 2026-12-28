// Copied into an isolated consumer by verify-editor-packages.mjs.
import { verifyOtioMix } from "./verify-otio-mix.mjs";
import { createCatalog, createEditPlanner } from "@kitsra/kavio-mcp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateComposition } from "@kitsra/kavio-schema";
import { auditComposition, excerptRequests, ingestEdit, inspectEdit, transcribeRecording } from "@kitsra/kavio-render/editor";

const load = async path => JSON.parse(await readFile(path, "utf8"));
const cliRoot = "node_modules/@kitsra/kavio-cli";
const cli = join(cliRoot, (await load(join(cliRoot, "package.json"))).bin.kavio);
function invoke(...args) {
  try {
    return JSON.parse(execFileSync(process.execPath, [cli, "--json", ...args], { encoding: "utf8", timeout: 45000 }));
  } catch (error) {
    throw new Error(error.stdout || error.message);
  }
}
async function verifyExcerptClock(call) {
  // Check a scene starting halfway through a frame. The first visible frame
  // is source frame 1. The independent track is already aligned to it.
  const fractional={version:2,width:320,height:180,duration:2,fps:24,captions:false,
    sources:[{source:"take.mp4",duration:2,offset:0,audio:true}],
    scenes:[{id:"tie",sourceIndex:0,start:1/48,end:1.75}],
    words:[{word:"Before.",start:0.03,end:0.21},{word:"Keep.",start:0.26,end:0.74},
      {word:"After.",start:0.79,end:1}],
    audioClips:[{id:"sync",sourceIndex:0,startFrame:0,offsetFrames:1,durationFrames:24}]};
  const edge={project:"fractional.json",baseRevision:inspectEdit(fractional).revision};
  await writeFile(edge.project,JSON.stringify(fractional),{flag:"wx"});
  const query={queries:["keep"]};
  const preview=invoke("edit-search",edge.project,"--revision",edge.baseRevision,"--query","keep");
  assert.deepEqual(preview.matches[0].occurrences,[{id:"tie",startFrame:5,endFrame:17}]);
  const menu=await call("select_excerpts",{...edge,...query});
  const resolveQuote={...query,shortlistId:menu.shortlistId,ids:[1]};
  const selection=await call("select_excerpts",{...edge,...resolveQuote});
  assert.deepEqual(selection,excerptRequests(fractional,edge.baseRevision,resolveQuote));
  const [quote]=selection.excerpts;
  assert.deepEqual([quote.start,quote.end],[0.25,0.75]);
  const saved=await call("apply_edit",{project:edge.project,...quote.request,filename:"fractional-cut.json"});
  const extracted=await load("fractional-cut.json");
  assert.equal(extracted.audioClips[0].offsetFrames,6);
  assert.equal(inspectEdit(extracted).frames,12);
  return {...preview.matches[0].occurrences[0],audioOffset:extracted.audioClips[0].offsetFrames,
    revision:saved.revision};
}

const schema = await load(new URL(import.meta.resolve("@kitsra/kavio-schema/schema")));
const presetSchema = schema.$defs.exportPreset.properties;
assert.ok(presetSchema.format.enum.includes("png"));
assert.equal(presetSchema.frame.minimum,0);
const poster = {version:"0.1",composition:{width:320,height:180,fps:24,durationFrames:24},
  assets:{},layers:[{id:"tile",type:"shape",shape:"rect",startFrame:0,durationFrames:24,fill:"#000000"}],
  exports:[{name:"poster",format:"png",frame:23,width:320,height:180}]};
assert.equal(validateComposition(poster).ok,true);
await writeFile("poster.json",JSON.stringify(poster));
assert.deepEqual(invoke("migrate","poster.json").document,poster);
poster.exports[0].frame=24;
assert.equal(validateComposition(poster).ok,false);
// A base layout can pass while a single social preset clips the title.
for (const style of ["textStyle","captionStyle"])
  assert.equal(schema.$defs[style].properties.gradient.$ref,"#/$defs/shapeGradient");
const title={id:"heading",type:"text",text:"Wide heading",startFrame:0,durationFrames:24,
  position:{x:10,y:15},anchor:"top-left",size:{width:300,height:80},
  style:{fontFamily:"sans-serif",fontSize:24,wrap:false,gradient:{kind:"linear",angle:90,
    stops:[{offset:0,color:"#ff0000"},{offset:1,color:"#0000ff"}]}}};
const layout={...poster,layers:[title],exports:[
  {...poster.exports[0],name:"clean",frame:3},
  {...poster.exports[0],name:"narrow",frame:21,layerOverrides:{heading:{size:{width:25}}}}
]};
const clean=await auditComposition(layout,{preset:"clean"});
assert.equal(clean.passed,true);
assert.deepEqual(clean.sampledFrames,[3]);
await writeFile("layout.json",JSON.stringify(layout));
const narrow=invoke("audit","layout.json","--export","narrow");
assert.equal(narrow.preset,"narrow");
assert.equal(narrow.passed,false);
assert.deepEqual(narrow.sampledFrames,[21]);
assert.ok(narrow.issues.some(row=>row.code==="TEXT_OVERFLOW" && row.element==="heading"));
const doctor = invoke("doctor");
assert.equal(doctor.workflows.render.ready, true);
assert.equal(doctor.checks.find(c => c.id === "mp4")?.evidence, "decoded-h264-aac");
assert.equal(doctor.workflows["render-video"].ready, true);
assert.equal(doctor.workflows.transcribe.ready, false);
assert.equal(doctor.workflows.native.ready, false);
const bound = await transcribeRecording("take.mp4",async()=>load("words.json"));
assert.equal(bound.sourceSha256,createHash("sha256").update(await readFile("take.mp4")).digest("hex"));
await writeFile("bound.json", JSON.stringify(bound), {flag:"wx",mode:0o600});
await writeFile("wrong.json", JSON.stringify({...bound,sourceSha256:"0".repeat(64)}), {flag:"wx",mode:0o600});
assert.throws(()=>invoke("edit","take.mp4","--out","wrong","--words","wrong.json"),/TRANSCRIPT_MISMATCH/);
await assert.rejects(access("wrong"),{code:"ENOENT"});
for (const [folder, flags] of [["silent", ["--no-speech"]], ["timed", ["--words", "words.json"]]]) {
  const first = invoke("edit", "take.mp4", ...flags, "--out", folder);
  assert.equal(first.words, folder === "silent" ? 0 : 1);
  const input = folder + "/edit.json";
  const info = invoke("edit-inspect", "--editor-protocol=1", input);
  assert.equal(info.editorProtocol, 1);
  const ingested = await ingestEdit(["take.mp4"], {
    projectDir:folder, restricted:true,
    ...(folder === "silent" ? {noSpeech:true} : {transcripts:[await load("words.json")]})
  });
  assert.equal(inspectEdit(ingested).revision, info.revision);
  assert.equal(info.revision, inspectEdit(await load(input)).revision);
  const identity = invoke("edit-identity", input);
  assert.equal(identity.revision, info.revision);
  assert.equal(identity.words.length, first.words);
  assert.match(identity.assets[0].sha256, /^[a-f0-9]{64}$/);
  const analysis = invoke("edit-analyze", input, "--channels", "demo");
  assert.equal(analysis.recordings[0].speakers.turns.length, 1);
  assert.equal(analysis.recordings[0].sha256, identity.assets[0].sha256);
  const hits = invoke("edit-search", input, "--revision", info.revision, "--query", "demo");
  assert.equal(hits.matches.length, first.words);
  const framing = folder + "/framing.json";
  await writeFile(framing, JSON.stringify({ width: 90, height: 160, sources: [
    { overrides: [{ start: 0, end: 1, x: 0.3, y: 0.5 }] },
  ] }));
  const portrait = folder + "/portrait.json";
  const report = invoke("edit-reframe", input, "--config", framing, "--revision", info.revision, "--out", portrait);
  assert.equal(report.decisions[0][0].reason, "manual");
  assert.equal(invoke("edit-inspect", portrait).revision, report.revision);
  const master = invoke("edit-render", portrait, "--out", folder + "/portrait.mp4", "--target-lufs", "-16");
  assert.equal(master.frames, info.frames);
  assert.equal(master.backends[folder === "silent" ? "ffmpeg-direct" : "browser-overlay"], 1);
  assert.equal(master.mix.targetMet, true);
  const request = { baseRevision: info.revision, operations: [
    { op: "trim_scene", id: info.scenes[0].id, start: 0.2, end: 1.2 },
  ] };
  await writeFile(folder + "/request.json", JSON.stringify(request));
  const args = ["edit-apply", input, "--ops", folder + "/request.json"];
  const plan = invoke(...args, "--dry-run");
  const revision = folder + "/v2.json";
  assert.equal(invoke(...args, "--out", revision).revision, plan.revision);
  await writeFile(folder + "/commit.json", JSON.stringify({ ...request, requestId: "trim", generation: 0 }));
  const commitArgs = ["edit-commit", input, "--ops", folder + "/commit.json"];
  assert.equal(invoke(...commitArgs).committed.revision, plan.revision);
  assert.equal(invoke(...commitArgs).replayed, true);
  assert.equal(invoke("edit-history", input).head.generation, 1);
  assert.equal(invoke("edit-checkout", input, "--generation", "1", "--out", folder + "/branch.json").revision, plan.revision);
  assert.deepEqual(invoke("edit-identity", revision).words, identity.words);
  invoke("edit-review", revision, "--out", folder + "/review-v2.html");
  assert.ok((await readFile(folder + "/review-v2.html", "utf8")).includes("Remove selected words"));
  assert.match(identity.sourceDigest,/^[a-f0-9]{64}$/);
  assert.throws(()=>invoke("edit-render",revision,"--revision",plan.revision,
    "--source-digest","0".repeat(64),"--out",folder+"/cut.mp4"),/SOURCE_MISMATCH/);
  await assert.rejects(access(folder+"/cut.mp4"),{code:"ENOENT"});
  const cut = invoke("edit-render", revision, "--revision", plan.revision,
    "--source-digest",identity.sourceDigest,"--out",folder+"/cut.mp4");
  assert.equal(cut.sourceDigest,identity.sourceDigest);
  assert.equal(cut.revision, plan.revision);
  assert.equal(cut.frames, 30);
  assert.match(cut.sha256,/^[a-f0-9]{64}$/);
  const checked=invoke("audit-media",folder+"/cut.mp4","--expected-sha256",cut.sha256);
  assert.equal(checked.passed,true);
  assert.equal(checked.sha256,cut.sha256);
  assert.equal(invoke("storyboard", folder + "/cut.mp4", "--expected-sha256", cut.sha256, "--frames", "0,29", "--out", folder + "/board").samples.length, 2);
}
const otioMix = await verifyOtioMix(invoke);
const mcpRoot = "node_modules/@kitsra/kavio-mcp";
const mcp = join(mcpRoot, (await load(join(mcpRoot, "package.json"))).bin["kavio-mcp"]);
let response;
const client = new Client({ name: "packed-kavio-test", version: "1" });
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [mcp],
    env: { ...process.env, KAVIO_EDIT_ROOT: process.cwd() } }));
  const { tools } = await client.listTools();
  const prompt = await client.getPrompt({name:"revise_recording",arguments:{
    project:"timed/edit.json",brief:"Preview a shorter introduction."
  }});
  if (!prompt.messages[0].content.text.includes("plan_edit")) throw new Error("Missing packaged revision prompt");
  async function call(name,args) {
    const result = await client.callTool({name,arguments:args});
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const environment = await call("doctor_edit",{});
  assert.equal(environment.workflows.render.ready,true);
  assert.equal(environment.checks.find(c => c.id === "mp4")?.evidence,"decoded-h264-aac");
  const shared = {project:"timed/edit.json"};
  const journal = await call("edit_history",shared);
  assert.equal(journal.storage.generations,1);
  assert.ok(journal.storage.bytes>0);
  assert.equal(journal.storage.maxGenerations,256);
  assert.equal(journal.storage.maxHistoryBytes,128*1024*1024);
  const bounded = createCatalog({editRoot:process.cwd(),editHistoryLimits:{maxHistoryBytes:journal.storage.bytes}});
  const commit = bounded.tools.find(t=>t.name==="commit_edit").handler;
  const replay = await commit({...shared,...await load("timed/commit.json")});
  assert.equal(replay.data.replayed,true);
  const denied = await commit({...shared,requestId:"undo",generation:1,baseRevision:journal.head.revision,restoreGeneration:0});
  assert.equal(denied.errors[0].code,"HISTORY_LIMIT");
  assert.deepEqual((await call("edit_history",shared)).storage,journal.storage);
  const mix = {project:"mix-input.json",...await load("mix-request.json")};
  const mixPlan = await call("plan_edit",mix);
  assert.equal(mixPlan.revision,otioMix.revision);
  assert.deepEqual(mixPlan.diff.sceneAudioChanged,["ramp","silent","repeat"]);
  assert.equal((await call("apply_edit",{...mix,filename:"mix-mcp.json"})).revision,otioMix.revision);
  assert.deepEqual(await load("mix-mcp.json"),await load("mix-project.json"));
  const project = "timed/ingested.json";
  const wrong = await client.callTool({name:"ingest_edit",arguments:{
    project,recordings:["take.mp4"],transcripts:["wrong.json"]}});
  assert.equal(wrong.isError,true);
  assert.equal(JSON.parse(wrong.content[0].text)[0].code,"TRANSCRIPT_MISMATCH");
  await assert.rejects(access(project),{code:"ENOENT"});
  const ingested = await call("ingest_edit",{project,recordings:["take.mp4"],transcripts:["bound.json"]});
  const excerptClock=await verifyExcerptClock(call);
  const search={project,baseRevision:ingested.revision,queries:["demo"]};
  const shortlist=await call("select_excerpts",search);
  assert.deepEqual(shortlist.choices,[{choice:1,text:"demo"}]);
  const selected=await call("select_excerpts",{...search,shortlistId:shortlist.shortlistId,ids:[1]});
  const excerpt=await call("plan_edit",{project,...selected.excerpts[0].request});
  assert.equal(excerpt.frames,21);
  const scope={...search,analysis:"speakers.json",sourceIndex:0,speaker:"presenter"};
  await call("analyze_edit",{project,baseRevision:ingested.revision,filename:scope.analysis,channels:[scope.speaker]});
  assert.deepEqual((await call("select_excerpts",{...scope,speaker:"unknown"})).choices,[]);
  const filtered=await call("select_excerpts",scope);
  assert.deepEqual(filtered.choices,shortlist.choices);
  assert.notEqual(filtered.shortlistId,shortlist.shortlistId);
  const resolved=await call("select_excerpts",{...scope,shortlistId:filtered.shortlistId,ids:[1]});
  assert.deepEqual(resolved.excerpts,selected.excerpts);
  const first = {project,...await load("timed/request.json")};
  const sceneIds=ingested.scenes.map(scene=>scene.id);
  const bound = createEditPlanner({editRoot:process.cwd(),project,baseRevision:ingested.revision,sceneIds});
  assert.deepEqual(bound.inputSchema.properties.operations.items.properties.id.enum,sceneIds);
  const unknown=await bound.handler({operations:[{op:"remove_scene",id:"invented"}]});
  assert.match(unknown.errors[0].message,/from this inspection/);
  const preview = await bound.handler({operations:first.operations});
  assert.equal(preview.ok,true);
  const predicted = await call("plan_edit",first);
  assert.deepEqual(preview.data,predicted);
  const saved = await call("apply_edit",{...first,filename:"mcp.json"});
  assert.equal(saved.revision,predicted.revision);
  const output = {project:"timed/mcp.json",baseRevision:saved.revision,filename:"mcp.mp4"};
  const {sourceDigest}=await call("identify_edit",{project,baseRevision:ingested.revision});
  assert.equal(sourceDigest,invoke("edit-identity","timed/edit.json").sourceDigest);
  const approved={project,brief:"Revise the approved recording.",sourceDigest};
  const promptText=(await client.getPrompt({name:"revise_recording",arguments:approved})).messages[0].content.text;
  assert.deepEqual(JSON.parse(promptText.split("\n").at(-1)),approved);
  assert.match(promptText,/expectedSourceDigest/);
  assert.match(promptText,/SOURCE_MISMATCH/);
  const mismatch=await client.callTool({name:"render_edit",arguments:{...output,expectedSourceDigest:"0".repeat(64)}});
  assert.equal(mismatch.isError,true);
  assert.equal(JSON.parse(mismatch.content[0].text)[0].code,"SOURCE_MISMATCH");
  await assert.rejects(access("timed/mcp.mp4"),{code:"ENOENT"});
  const pinned=await call("render_edit",{...output,expectedSourceDigest:sourceDigest});
  assert.equal(pinned.sourceDigest,sourceDigest);
  output.expectedSha256=pinned.sha256;
  assert.match(output.expectedSha256,/^[a-f0-9]{64}$/);
  assert.equal((await call("audit_edit_export",output)).passed,true);
  // Preserve both stream boundaries but remove audio packets in the middle.
  const damaged = "timed/hole.mp4";
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","color=s=160x90:r=30:d=2",
    "-f","lavfi","-i","anullsrc=r=48000:cl=stereo:d=2","-af","aselect='not(between(t,0.5,0.8))'",
    "-c:v","libx264","-c:a","aac",damaged]);
  const digest = createHash("sha256").update(await readFile(damaged)).digest("hex");
  const check = invoke("audit-media",damaged,"--expected-sha256",digest);
  const remote = await call("audit_edit_export",{...output,filename:"hole.mp4",expectedSha256:digest});
  assert.equal(check.passed,false);
  assert.equal(remote.passed,false);
  assert.equal(remote.sha256,digest);
  assert.equal(check.startDeltaSeconds,0);
  assert.equal(check.endDeltaSeconds,0);
  assert.deepEqual(check.issues,remote.issues);
  assert.deepEqual(check.issues.map(i=>[i.code,i.startFrame,i.endFrame]),[["AUDIO_GAP",15,25]]);
  const board = await call("storyboard_edit",{...output,folder:"mcp-board"});
  assert.equal(board.sha256,output.expectedSha256);
  for (const frame of [0,29]) assert.ok(board.samples.some(sample=>sample.frame===frame));
  const next = {project:output.project,baseRevision:ingested.revision,filename:"follow-up.json",
    operations:[{op:"set_captions",enabled:false}]};
  const stale = await client.callTool({name:"apply_edit",arguments:next});
  assert.equal(stale.isError,true);
  assert.match(stale.content[0].text,/STALE_REVISION/);
  const info = await call("inspect_edit",{project:output.project});
  const restore = await call("plan_edit",{project:output.project,baseRevision:info.revision,
    operations:[{op:"set_scene_range",id:info.scenes[0].id,start:0,end:2}]});
  assert.equal(restore.revision,ingested.revision);
  const revised = await call("apply_edit",{...next,baseRevision:info.revision});
  const final = {project:"timed/follow-up.json",baseRevision:revised.revision,filename:"follow-up.mp4"};
  final.expectedSha256=(await call("render_edit",{...final,expectedSourceDigest:sourceDigest})).sha256;
  assert.notEqual(final.expectedSha256,output.expectedSha256);
  assert.equal((await call("audit_edit_export",final)).passed,true);
  // Both outputs have 30 frames and the same soundtrack. A revision-only
  // or duration-only check cannot detect the wrong sibling here.
  const swapped={...final,filename:output.filename};
  for (const [name,args] of [["audit_edit_export",swapped],
    ["storyboard_edit",{...swapped,folder:"wrong-board"}]]) {
    const rejected=await client.callTool({name,arguments:args});
    assert.equal(rejected.isError,true);
    assert.match(rejected.content[0].text,/EXPORT_MISMATCH/);
  }
  await assert.rejects(access("timed/wrong-board"),{code:"ENOENT"});
  assert.notEqual(revised.revision,info.revision);
  response = {excerptClock,sourceDigest,journal:journal.storage,audioGap:check.issues[0],speakerShortlistId:filtered.shortlistId,excerptRevision:excerpt.revision,ingestRevision:ingested.revision,tools:tools.map(t=>t.name),...info,followUp:revised.revision};
} finally { await client.close(); }
assert.equal(response.frames,30);
assert.equal(response.ingestRevision,invoke("edit-inspect","timed/edit.json").revision);
assert.equal(response.ingestRevision,invoke("edit-inspect","timed/ingested.json").revision);
assert.equal(response.revision,invoke("edit-inspect","timed/v2.json").revision);
for (const tool of ["doctor_edit","ingest_edit","identify_edit","analyze_edit","read_analysis","search_transcript","select_excerpts",
  "plan_edit","apply_edit","render_edit","audit_edit","storyboard_edit"]) assert.ok(response.tools.includes(tool));
function streams(file) {
  return execFileSync("ffmpeg",["-nostdin","-v","error","-xerror","-i",file,"-map","0:v","-map","0:a",
    "-f","streamhash","-hash","sha256","-"],{encoding:"utf8"}).trim().split("\n");
}
const decoded = streams("timed/cut.mp4");
assert.equal(decoded.length,2);
assert.deepEqual(streams("timed/mcp.mp4"),decoded);
const followUp = streams("timed/follow-up.mp4");
assert.notEqual(followUp[0],decoded[0]);
assert.equal(followUp[1],decoded[1]);

let python;
if (process.env.KAVIO_TEST_PYTHON === "1") {
  const isolated = (...args) => execFileSync("python3",["-I","-B",...args],{encoding:"utf8",timeout:60000});
  python = JSON.parse(isolated("verify.py",cli));
  isolated("verify-wheel.py");
  const wheel = JSON.parse(isolated("verify.py",cli,"--wheel"));
  assert.deepEqual(wheel,python);
  assert.deepEqual(streams("python-wheel/cut.mp4"),decoded);
  assert.equal(invoke("audit-media","python-wheel/cut.mp4").passed,true);
  python.wheel = wheel;
  assert.equal(python.sourceDigest,response.sourceDigest);
  assert.equal(python.mixRevision,otioMix.revision);
  assert.equal(python.revision,response.revision);
  assert.equal(python.excerptRevision,response.excerptRevision);
  assert.equal(python.speakerShortlistId,response.speakerShortlistId);
  assert.deepEqual(streams("python/cut.mp4"),decoded);
  assert.equal(invoke("audit-media","python/cut.mp4").passed,true);
  assert.equal(invoke("edit-inspect","python/v2.json").frames,30);
}
let benchmark;
if (process.env.KAVIO_TEST_BENCHMARK==="1") {
  benchmark = JSON.parse(execFileSync(process.execPath,["benchmarks/agent-editing/run.mjs"],{encoding:"utf8",timeout:60000}));
  assert.equal(benchmark.mode,"cli");
  assert.deepEqual(benchmark.results.map(r=>r.id),Array.from({length:10},(_,i)=>String(i+1).padStart(2,"0")));
}
// This fixture is generated entirely by the verifier. Return it only over
// the private guest pipe and strip it before creating any evidence manifest.
const sample = process.env.KAVIO_RETURN_TEST_CUT==="1" ? (await readFile("timed/cut.mp4")).toString("base64") : undefined;
console.log(JSON.stringify({sample,journal:response.journal,audioGap:response.audioGap,otioMix,benchmark,platform:process.platform,arch:process.arch,node:process.version,
  sourceDigest:response.sourceDigest,boundSourceSha256:bound.sourceSha256,checks:doctor.checks,excerptClock:response.excerptClock,speakerShortlistId:response.speakerShortlistId,excerptRevision:response.excerptRevision,revision:response.revision,followUp:response.followUp,decoded,ingestRevision:response.ingestRevision,tools:response.tools,python}));
