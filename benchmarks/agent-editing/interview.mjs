import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewHtml } from "../../packages/cli/editor/project.mjs";
import { selectInterview, checkApproval, digest } from "./interview-selection.mjs";
import { checksum, sourceDigest } from "../../packages/render/editor/identity.mjs";
import { analyzeEdit, auditComposition, auditMedia, checkoutEdit, commitEdit, composition,
  createExcerptSelector, createStoryboard, editHistory, ingestEdit, inspectEdit, planEdits, reframeEdit, renderEdit,
  rttmProvider, storyboardFrames } from "../../packages/render/editor/index.mjs";

const [, , brief, destination, mode] = process.argv;
const read = async path => JSON.parse(await readFile(path,"utf8"));
const briefBytes=await readFile(brief);
const input=JSON.parse(briefBytes);
const local=mode?.startsWith("--local-selection=");
const approval=local ? await read(mode.slice("--local-selection=".length)) : undefined;
if (input.localSelection!==undefined && !local) throw Error("Local selection requires a separate approval file.");
if (mode !== undefined && !local) {
  assert.match(mode,/^--synthetic-agent=.+$/);
  const {syntheticInterview,titles}=await import("./select-interview.mjs");
  assert.deepEqual(input.clips.map(c=>[c.start,c.end]),[[0,4],[900,904],[1796,1800]]);
  assert.equal(input.selection,undefined);
  input.words=syntheticInterview().words;
  input.clips.forEach((clip,i)=>{clip.title=titles[i];});
  input.revision={start:900.5,end:903.5,index:1127,word:"Kai"};
}
const { media, words, rttm, framing, brand, clips, revision, selection } = input;
const source = resolve(dirname(brief), media);
const dir = resolve(destination);
const file = name => join(dir,name);
const save = (name,value) => writeFile(file(name), typeof value === "string" ? value : JSON.stringify(value,null,2));
assert.equal(clips.length,3);
assert.ok(brand && framing && rttm && words.length);
const { start, end, index, word } = revision;
assert.ok(start > clips[1].start && start < end && end < clips[1].end);
assert.ok(Number.isInteger(index) && words[index].start >= start && words[index].end <= end &&
  word !== words[index].word, "Choose a changed name inside the shortened clip.");
await mkdir(dir,{mode:0o700});
const original = await checksum(source);
if (local) checkApproval(approval,briefBytes,original);
const approvedSources=sourceDigest([original]);
const master = await ingestEdit([source], { projectDir:dir, fps:24, transcripts:[words], restricted:true });
assert.ok(master.audio && master.scenes.length === 1);
const analysis = await analyzeEdit(master,[source],file(".analysis"),{ providers:[rttmProvider(rttm)], restricted:true });
const framed = await reframeEdit(master,[source],{baseRevision:inspectEdit(master).revision,analysis,
  width:360,height:640,sources:[framing]});
await save("decisions.json",framed.summary.decisions);
for (const clip of clips) {
  const turns = framed.summary.decisions[0];
  const first = Math.ceil(clip.start*24);
  const last = Math.ceil(clip.end*24);
  assert.ok(turns.some((turn,i) => turn.reason === "speaker" && turn.frame < last &&
    (turns[i+1]?.frame ?? Infinity) > first), "Each excerpt needs a labeled speaker in frame.");
  assert.ok(master.words.some(w=>w.start >= clip.start && w.end <= clip.end), "Missing excerpt words.");
}
const id = master.scenes[0].id;
const range = ({start,end}) => ({op:"set_scene_range",id,start,end});
// Rebuild the choices on the actual framed revision. Never trust model times
// or silently remap a choice when transcript order or content has changed.
const baseRevision=inspectEdit(framed.project).revision;
let nominations;
let agent;
if (local) {
  const {localModel}=await import("./local-planner.mjs");
  nominations=await selectInterview({approval,briefBytes,sourceSha256:original,project:framed.project,
    loadModel:localModel,record:report=>save("selection.json",report)});
  await save("nominations.json",{baseRevision,nominations});
} else if (mode) {
  const {localModel}=await import("./local-planner.mjs");
  const {interviewAgent}=await import("./interview-agent.mjs");
  agent=interviewAgent(await localModel(mode.slice("--synthetic-agent=".length),false),
    report=>save("agent.json",report));
  nominations=await agent.nominate(framed.project);
  await save("nominations.json",{baseRevision,nominations});
}
if (selection) {
  const selector=createExcerptSelector(framed.project,baseRevision,selection.queries);
  assert.deepEqual(selector.choices,selection.choices,"Shortlist changed. Repeat selection.");
  nominations=selector.select(framed.project,selection.ids);
  assert.deepEqual(nominations.map(c=>[c.start,c.end]),clips.map(c=>[c.start,c.end]));
  await save("nominations.json",{baseRevision,nominations});
}
const rows = [];
async function deliver(label,project,expected) {
  const {frames,revision,scenes} = inspectEdit(project);
  assert.deepEqual(scenes.map(s=>[s.start,s.end]),[[expected.start,expected.end]]);
  assert.equal(frames,Math.round((expected.end-expected.start)*24));
  await save(label+".html",await reviewHtml(project));
  const focus = Math.floor((words[index].start-expected.start)*24);
  const samples = [...new Set([...storyboardFrames(project,8), ...(focus>=0 && focus<frames ? [focus] : [])])]
    .sort((a,b)=>a-b);
  const layout = await auditComposition(composition(project,[source]),{frames:samples});
  await save(label+".layout.json",layout);
  assert.ok(layout.passed,JSON.stringify(layout.issues));
  const video = file(label+".mp4");
  const result = await renderEdit(project,[source],file(".scenes"),video,
    false,true,"software",undefined,"auto",approvedSources);
  assert.equal(result.sourceDigest,approvedSources);
  const expectedSha256=result.sha256;
  assert.equal(result.frames,frames);
  const audit = await auditMedia(video,{expectedSha256});
  await save(label+".audio.json",audit);
  assert.ok(audit.passed && audit.fps===24,JSON.stringify(audit.issues));
  const [stream] = JSON.parse(execFileSync("ffprobe",["-v","error","-count_frames","-select_streams","v:0",
    "-show_entries","stream=width,height,nb_read_frames","-of","json",video])).streams;
  assert.deepEqual([stream.width,stream.height,Number(stream.nb_read_frames)],[360,640,frames]);
  const board=await createStoryboard(video,file(label+"-frames"),samples,{maxEdge:360,expectedSha256});
  assert.equal(board.sha256,expectedSha256);
  assert.equal(audit.sha256,expectedSha256);
  rows.push({label,frames,revision,sha256:expectedSha256,reviewIssues:[...layout.issues,...audit.issues].map(i=>i.code)});
}
for (const [i,clip] of clips.entries()) {
  const label = "clip"+(i+1);
  const plan = planEdits(framed.project,{baseRevision,operations:[
    ...(nominations ? nominations[i].operations : [range(clip)]),{op:"set_brand",brand},{op:"add_lower_third",id,frame:0,durationFrames:18,text:clip.title}
  ]},[source]);
  await save(label+".json",plan.project);
  await deliver(label,plan.project,clip);
}
async function hashes() {
  const results = {};
  for (const n of [1,2,3]) for (const suffix of [".json",".mp4",".html"]) {
    const name = "clip"+n+suffix;
    results[name] = await checksum(file(name));
  }
  return results;
}
const before = await hashes();
const anchor = file("clip2.json");
let current = await read(anchor);
const changes = [];
for (const [generation,label,target,expected] of [
  [0,"short",{start,end},[range(revision)]],
  [1,"final",{start,end:clips[1].end},[range({start,end:clips[1].end}),{op:"correct_word",index,word}]]
]) {
  const operations=agent ? await agent.revise(current,generation) : expected;
  assert.deepEqual(operations,expected);
  const request = { generation,requestId:label,baseRevision:inspectEdit(current).revision,operations };
  const plan = planEdits(current,{baseRevision:request.baseRevision,operations},[source]);
  const result = await commitEdit(anchor,request);
  assert.equal(result.head.revision,plan.summary.revision);
  await checkoutEdit(anchor,generation+1,file(label+".json"));
  current = await read(file(label+".json"));
  assert.deepEqual(current,plan.project);
  changes.push({request,diff:plan.summary.diff});
  await deliver(label,current,target);
}
assert.deepEqual(current.words,master.words.map((item,i)=>i===index ? {...item,word} : item));
assert.equal((await editHistory(anchor)).head.generation,2);
await save("changes.json",changes);
assert.deepEqual(await hashes(),before);
assert.equal(await checksum(source),original);
for (const row of rows) assert.equal(await checksum(file(row.label+".mp4")),row.sha256);
const evidence={version:2,duration:master.duration,rows,before,sourceUnchanged:true,originalsUnchanged:true,
  sourceSha256:original,sourceDigest:approvedSources,briefSha256:digest(briefBytes),
  ...(local && {selectionSha256:await checksum(file("selection.json")),kind:approval.kind}),
  humanReview:"pending"};
await save("review.json",{version:1,reviewer:null,interventions:null,interventionNotes:null,
  exports:rows.map(({label,sha256,revision})=>({label,sha256,revision,pacing:null,captions:null,framing:null,
    speaker:null,brand:null,issueFrame:null,notes:null}))});
await save("evidence.json",evidence);
await agent?.complete(async()=>{
  const verifier=fileURLToPath(new URL("./verify-interview.mjs",import.meta.url));
  const evidence=execFileSync(process.execPath,[verifier,dir],{encoding:"utf8",timeout:120000});
  await save("verified.json",JSON.parse(evidence));
});
