import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectEdit, planEdits } from "@kitsra/kavio-render/editor";
import { reviewHtml } from "../editor/project.mjs";
import { runCli } from "./helpers/run-cli.mjs";

const project = {
  version:2, width:320, height:180, fps:30, duration:12, words:[],
  sources:[{ source:"a.mp4", offset:0,duration:6,audio:true },{ source:"b.mp4", offset:6,duration:6,audio:true }],
  scenes:[{id:"a",sourceIndex:0,start:1,end:2},{id:"b",sourceIndex:1,start:7,end:8},{id:"c",sourceIndex:0,start:3,end:4}]
};
const baseRevision = inspectEdit(project).revision;
const request = (op,id="b",deltaFrames=6) => ({baseRevision,operations:[{op,id,deltaFrames}]});
test("roll, slip, slide and ripple keep video and audio on their source frames", () => {
  for (const [mode, starts, lengths, affected] of [
    ["roll_edit",[30,30,96],[30,36,24],["b","c"]],
    ["slip_scene",[30,36,90],[30,30,30],["b"]],
    ["slide_scene",[30,30,96],[36,30,24],["a","c"]],
    ["ripple_in",[30,36,90],[30,24,30],["b"]],
    ["ripple_out",[30,30,90],[30,36,30],["b"]]
  ]) {
    const {document, summary} = planEdits(project,request(mode));
    for (const items of [document.layers,document.audio]) {
      assert.deepEqual(items.map(item=>item.offsetFrames),starts,mode);
      assert.deepEqual(items.map(item=>item.durationFrames),lengths,mode);
      assert.deepEqual(items.map(item=>item.startFrame),[0,lengths[0],lengths[0]+lengths[1]]);
    }
    assert.deepEqual(summary.estimatedInvalidatedScenes,affected);
    assert.equal(inspectEdit(project).revision,baseRevision);
  }
});
test("reject a missing neighbor, source overflow, empty scene and removed speech atomically", () => {
  for (const [op,id,n] of [["slide_scene","a",1],["roll_edit","c",1],["slip_scene","b",-31],
    ["roll_edit","b",30],["ripple_out","b",-30],["slip_scene","a",0.5],["ripple_in","b",0]]) {
    const batch = request(op,id,n);
    batch.operations.unshift({op:"set_captions",enabled:false});
    assert.throws(()=>planEdits(project,batch),/operations\[1\]/);
    assert.equal(inspectEdit(project).revision,baseRevision);
  }
  const removed={...project,words:[{word:"um",start:8,end:8.1}],removedWordIndexes:[0]};
  assert.throws(()=>planEdits(removed,{...request("roll_edit"),baseRevision:inspectEdit(removed).revision}),/removed speech/);
});
test("CLI trim plans match SDK revisions",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-trims-"));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const req=request("slide_scene");
  await writeFile(join(dir,"project.json"),JSON.stringify(project));
  await writeFile(join(dir,"ops.json"),JSON.stringify(req));
  const result=await runCli(["edit-apply","project.json","--ops","ops.json","--dry-run","--json"],{cwd:dir});
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.equal(JSON.parse(result.stdout).revision,planEdits(project,req).summary.revision);
});
test("review page trim is one reversible edit and rejects the last cut", {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-trims-ui-"));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const file=join(dir,"review.html");
  await writeFile(file,await reviewHtml(project));
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(pathToFileURL(file).href);
  await page.locator(".scene").last().click();
  await page.locator("#trimForward").click();
  assert.match(await page.locator("#trimResult").innerText(),/adjacent/);
  assert.ok(await page.locator("#undo").isDisabled());
  await page.locator(".scene").nth(1).click();
  await page.locator("#trimMode").selectOption("slide_scene");
  await page.locator("#trimForward").click({modifiers:["Shift"]});
  await page.locator("#undo").click();
  assert.ok(await page.locator("#undo").isDisabled());
  await page.locator("#redo").click();
  const download=page.waitForEvent("download");
  await page.locator("#download").click();
  const saved=JSON.parse(await readFile(await (await download).path(),"utf8"));
  assert.deepEqual(saved.scenes,planEdits(project,request("slide_scene","b",5)).project.scenes);
});

test("split, join and duplicate are deterministic and invalidate only changed output", () => {
  const split = { op:"split_scene", id:"b", frame:16 };
  const batch = operations => planEdits(project,{baseRevision,operations});
  const first = batch([split]);
  assert.deepEqual(first,batch([split]));
  assert.deepEqual(first.summary.diff.added,["scene-copy-1"]);
  assert.equal(first.summary.diff.reordered,false);
  assert.deepEqual(first.summary.estimatedInvalidatedScenes,["b","scene-copy-1"]);
  assert.equal(first.summary.frames,90);
  assert.deepEqual(batch([split,{op:"join_scene",id:"b"}]).project,project);
  const copies=batch([{op:"duplicate_scene",id:"b"},{op:"duplicate_scene",id:"b"}]);
  assert.equal(copies.summary.frames,150);
  assert.deepEqual(copies.summary.diff.added,["scene-copy-2","scene-copy-1"]);
  assert.throws(()=>batch([{op:"join_scene",id:"b"}]),/different source/);
  assert.throws(()=>batch([{...split,frame:30}]),/strictly inside/);
});

const range = {op:"overwrite_source",atFrame:20,sourceIndex:1,inFrame:120,durationFrames:45};
test("insert, overwrite and extract preserve paired sound and picture across scene edges", () => {
  for (const [action, offsets,lengths] of [
    [range,[30,120,95],[20,45,25]],
    [{...range,op:"insert_source"},[30,120,50,30,90],[20,45,10,30,30]],
    [{op:"extract_range",atFrame:20,durationFrames:45},[30,95],[20,25]],
    [{...range,op:"insert_source",atFrame:90},[30,30,90,120],[30,30,30,45]],
    [{...range,atFrame:0,durationFrames:5},[120,35,30,90],[5,25,30,30]]
  ]) {
    const {document,summary} = planEdits(project,{baseRevision,operations:[action]});
    for (const stream of [document.layers,document.audio]) {
      assert.deepEqual(stream.map(s=>s.offsetFrames),offsets);
      assert.deepEqual(stream.map(s=>s.durationFrames),lengths);
    }
    assert.equal(summary.frames,lengths.reduce((a,b)=>a+b,0));
    assert.equal(inspectEdit(project).revision,baseRevision);
  }
  for(const action of [{...range,atFrame:46},{...range,sourceIndex:2},{...range,inFrame:136},
    {...range,inFrame:0.1},{op:"extract_range",atFrame:0,durationFrames:90}])
    assert.throws(()=>planEdits(project,{baseRevision,operations:[action]}),/operations\[0\]/);
  const removed={...project,removedWordIndexes:[0],words:[{word:"hidden",start:10,end:10.1}]};
  assert.throws(()=>planEdits(removed,{baseRevision:inspectEdit(removed).revision,operations:[range]}),/removed speech/);
});

test("source edits export the same revision as the SDK and undo as a single transaction",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-range-"));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const file=join(dir,"review.html");
  await writeFile(file,await reviewHtml(project));
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(pathToFileURL(file).href);
  await page.getByText("Source and sequence edits",{exact:true}).click();
  await page.locator("#rangeSource").selectOption("1");
  await page.locator("#rangeAt").fill("20");
  await page.locator("#rangeIn").fill("120");
  await page.locator("#rangeLength").fill("45");
  await page.locator("#overwriteSource").click();
  assert.match(await page.locator("#rangeResult").innerText(),/Updated/);
  const download=page.waitForEvent("download");
  await page.locator("#download").click();
  const saved=JSON.parse(await readFile(await (await download).path(),"utf8"));
  assert.deepEqual(saved.scenes,planEdits(project,{baseRevision,operations:[range]}).project.scenes);
  await page.locator("#undo").click();
  assert.ok(await page.locator("#undo").isDisabled());
  await page.locator("#insertSource").click();
  assert.equal(await page.locator(".scene").count(),5);
  await page.locator("#extractRange").click();
  assert.equal(await page.locator(".scene").count(),4);
});

for(const [name,operations,isBlue] of [
  ["overwrite across three scenes",[range],f=>f>=20 && f<65],
  ["duplicating, moving and removing scene ranges",[
    {op:"duplicate_scene",id:"a",count:2,toIndex:3},
    {op:"move_scene",id:"b",count:2,toIndex:0},
    {op:"remove_scene",id:"a",count:2}
  ],f=>f<30 || f>=60]
]) test(name+" cuts picture and tone on the requested frames",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
  const {execFileSync} = await import("node:child_process");
  const {renderEdit} = await import("@kitsra/kavio-render/editor");
  const dir=await mkdtemp(join(tmpdir(),"kavio-range-av-"));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const sources=project.sources.map(s=>join(dir,s.source));
  for (const [i,path] of sources.entries()) execFileSync("ffmpeg",["-v","error","-f","lavfi","-i",
    "color="+(i?"blue":"red")+":s=320x180:r=30:d=6","-f","lavfi","-i",
    "sine=frequency="+(i?880:440)+":sample_rate=48000:duration=6","-c:v","libx264","-c:a","aac",path]);
  const next=planEdits(project,{baseRevision,operations}).project;
  const output=join(dir,"out.mp4");
  await renderEdit(next,sources,join(dir,"cache"),output);
  const decode=(...flags)=>execFileSync("ffmpeg",["-v","error","-xerror","-i",output,...flags,"-"]);
  const pts=JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0","-show_frames",
    "-show_entries","frame=best_effort_timestamp_time","-of","json",output])).frames;
  assert.equal(pts.length,90);
  pts.forEach((v,f)=>assert.ok(Math.abs(Number(v.best_effort_timestamp_time)-f/30)<0.001,
    "unexpected timestamp at frame "+f+": "+v.best_effort_timestamp_time));
  const rgb=decode("-vf","scale=1:1","-fps_mode","passthrough","-pix_fmt","rgb24","-f","rawvideo");
  const pcm=decode("-ar","48000","-ac","1","-f","s16le");
  assert.equal(rgb.length,90*3);
  for(let f=0;f<90;f++){
    const blue=isBlue(f);
    assert.ok(rgb[3*f+(blue?2:0)]>200,"picture frame "+f);
    let crossings=0;
    for(let i=f*1600+200;i<f*1600+1400;i++)
      if(pcm.readInt16LE(2*i)<0 && pcm.readInt16LE(2*i+2)>=0) crossings++;
    assert.ok(Math.abs(crossings-(blue?22:11))<=1,"tone frame "+f+" crossings "+crossings);
  }
});

test("long edits reuse verified audio through visual changes and repair corrupt AAC",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
  const {execFileSync} = await import("node:child_process");
  const {renderEdit} = await import("@kitsra/kavio-render/editor");
  const {manageCache} = await import("../editor/cache.mjs");
  const {readdir} = await import("node:fs/promises");
  const dir=await mkdtemp(join(tmpdir(),"kavio-soundtrack-"));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const source=join(dir,"input.mp4"), cache=join(dir,"cache");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=blue:s=320x180:r=24:d=2",
    "-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=2","-c:v","libx264","-c:a","aac",source]);
  const cut={version:1,width:320,height:180,fps:24,audio:true,source,duration:2,
    words:[{word:"test",start:0.1,end:0.5}],
    scenes:Array.from({length:15},(_,i)=>({id:"s"+i,start:0,end:1}))};
  const exportCut=name=>renderEdit(cut,[source],cache,join(dir,name+".mp4"));
  const first=await exportCut("first");
  assert.equal(first.soundtrackReused,false);
  const second=await exportCut("second");
  assert.equal(second.soundtrackReused,true);
  assert.deepEqual(await readFile(first.output),await readFile(second.output));
  cut.words[0].word="new";
  assert.equal((await exportCut("text")).soundtrackReused,true);
  const mix=(await readdir(cache)).find(name=>name.startsWith("mix-"));
  await writeFile(join(cache,mix),"corrupted");
  assert.equal((await exportCut("repair")).soundtrackReused,false);
  assert.equal((await exportCut("repaired")).soundtrackReused,true);
  cut.scenes[3]={id:"s3",start:1,end:2};
  assert.equal((await exportCut("timing")).soundtrackReused,false);
  await manageCache(cache,{maxBytes:0,apply:true});
  assert.deepEqual(await readdir(cache),[]);
});

test("set_scene_range adjusts both edges in source seconds without crossing recordings or restoring speech",()=>{
  const replace=(start,end)=>({op:"set_scene_range",id:"b",start,end});
  const plan=(input,...operations)=>planEdits(input,{baseRevision:inspectEdit(input).revision,operations});
  const next=plan(project,replace(6.5,7.5));
  assert.deepEqual(next.summary.diff.trimmed,[{id:"b",from:[7,8],to:[6.5,7.5]}]);
  for (const track of [next.document.layers,next.document.audio]) {
    assert.equal(track[1].offsetFrames,15);
    assert.equal(track[1].durationFrames,30);
  }
  assert.deepEqual(plan(next.project,replace(7,8)).project,project);
  for (const pair of [[5.9,7],[7,12.1],[7,7],[7,7.001],[Number.NaN,7],[7,Infinity]]) {
    assert.throws(()=>plan(project,replace(6.5,7.5),replace(...pair)),/operations\[1\]/);
    assert.equal(inspectEdit(project).revision,baseRevision);
  }
  const muted={...project,words:[{word:"private",start:6.5,end:6.8}],removedWordIndexes:[0]};
  assert.throws(()=>plan(muted,replace(6.7,8)),/removed speech/);
  assert.throws(()=>plan(muted,replace(6.5,6.6)),/removed speech/);
  assert.equal(plan(muted,replace(6.8,8)).summary.frames,96);
  assert.equal(plan(muted,replace(6,6.5)).summary.frames,75);
  assert.throws(()=>plan(project,{...replace(6.5,8),op:"trim_scene"}),/inside the current scene/);
});

test("CLI restores the opening and shortens the tail in one planned operation",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-trim-both-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const req={baseRevision,operations:[{op:"set_scene_range",id:"b",start:6,end:7.25}]};
  await writeFile(join(dir,"project.json"),JSON.stringify(project));
  await writeFile(join(dir,"ops.json"),JSON.stringify(req));
  for (const args of [["--dry-run"],["--out","next.json"]]) {
    const result=await runCli(["--json","edit-apply","project.json","--ops","ops.json",...args],{cwd:dir});
    assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(result.stdout).revision,planEdits(project,req).summary.revision);
  }
  assert.deepEqual(JSON.parse(await readFile(join(dir,"project.json"),"utf8")),project);
  assert.deepEqual(JSON.parse(await readFile(join(dir,"next.json"),"utf8")),planEdits(project,req).project);
});

test("duplicate_scene inserts at an exact sequence boundary without moving the original",()=>{
  const paste=toIndex=>planEdits(project,{baseRevision,operations:[{op:"duplicate_scene",id:"b",toIndex}]});
  for (const toIndex of [0,1,2,3]) {
    const {project:output,document}=paste(toIndex);
    const scenes=output.scenes.slice();
    const [copy]=scenes.splice(toIndex,1);
    assert.deepEqual(copy,{...project.scenes[1],id:"scene-copy-1"});
    assert.deepEqual(scenes,project.scenes);
    assert.equal(document.layers[toIndex].offsetFrames,30);
    assert.equal(document.audio[toIndex].startFrame,toIndex*30);
  }
  for(const bad of [null,-1,1.5,4,"2"]) assert.throws(()=>paste(bad),/insertion index/);
});

test("duplicate_scene snapshots ordered ranges at the original boundary and checks the whole group",()=>{
  const batch=(count,toIndex)=>planEdits(project,{baseRevision,operations:[
    {op:"duplicate_scene",id:"a",count,...(toIndex===undefined?{}:{toIndex})}
  ]});
  const result=batch(2);
  assert.deepEqual(result.project.scenes.map(s=>s.id),["a","b","scene-copy-1","scene-copy-2","c"]);
  assert.deepEqual(result.project.scenes.map(s=>s.sourceIndex),[0,1,0,1,0]);
  assert.deepEqual(batch(3,1).project.scenes.map(s=>s.start),[1,1,7,3,7,3]);
  for(const count of [0,null,1.5,4,101,"2"]) assert.throws(()=>batch(count),/consecutive scenes/);
  const withRemoved={...project,words:[{word:"gone",start:7.2,end:7.4}],removedWordIndexes:[0]};
  assert.throws(()=>planEdits(withRemoved,{baseRevision:inspectEdit(withRemoved).revision,
    operations:[{op:"duplicate_scene",id:"a",count:2}]}),/restore removed speech/);
  assert.equal(withRemoved.scenes.length,3);
});

test("group moves use final sequence positions and preserve IDs while removal keeps one scene",()=>{
  const edit=(op,id,count,toIndex)=>planEdits(project,{baseRevision,operations:[
    {op,id,count,...(toIndex===undefined?{}:{toIndex})}
  ]}).project.scenes.map(s=>s.id);
  assert.deepEqual(edit("move_scene","a",2,1),["c","a","b"]);
  assert.deepEqual(edit("move_scene","b",2,0),["b","c","a"]);
  assert.deepEqual(edit("remove_scene","b",2),["a"]);
  assert.throws(()=>edit("move_scene","a",2,2),/destination/);
  assert.throws(()=>edit("remove_scene","a",3),/last scene/);
  assert.throws(()=>edit("remove_scene","c",2),/consecutive/);
});

test("roll previews use the compiled source clocks across repeated scenes without touching the project",async()=>{
  const {inspectRollEdit}=await import("@kitsra/kavio-render/editor");
  const input=structuredClone(project);
  input.scenes[0].start+=0.49/30;
  input.scenes[0].end+=0.51/30;
  input.scenes[1].start+=0.51/30;
  input.scenes[1].end+=0.49/30;
  input.scenes.push({...input.scenes[0],id:"reprise"});
  const before=JSON.stringify(input);
  const baseRevision=inspectEdit(input).revision;
  for (const [id,i] of [["a",0],["b",1],["c",2]]) for(const deltaFrames of [-5,1,7]) {
    const {outgoing,incoming}=inspectRollEdit(input,id,deltaFrames);
    const {document}=planEdits(input,{baseRevision,operations:[{op:"roll_edit",id,deltaFrames}]});
    const layers=document.layers.filter(l=>l.type==="video");
    const a=layers[i],b=layers[i+1];
    assert.equal(outgoing.frame,b.startFrame-1);
    assert.equal(incoming.frame,b.startFrame);
    assert.equal(outgoing.sourceFrame,a.offsetFrames+a.durationFrames-1);
    assert.equal(incoming.sourceFrame,b.offsetFrames);
    assert.equal(outgoing.sceneId,id);
    assert.equal(incoming.sceneId,input.scenes[i+1].id);
    assert.equal(incoming.sourceIndex,input.scenes[i+1].sourceIndex);
  }
  assert.equal(JSON.stringify(input),before);
  for(const [id,n] of [["missing",0],["reprise",1],["a",30],["b",0.5],["a",-30]])
    assert.throws(()=>inspectRollEdit(input,id,n));
  assert.equal(JSON.stringify(input),before);
});

test("roll inspection enforces removed speech protection on either side",async()=>{
  const {inspectRollEdit}=await import("@kitsra/kavio-render/editor");
  const protectedEdit={...project,words:[{word:"hidden",start:2,end:2.1},{word:"hidden",start:6.9,end:7}],
    removedWordIndexes:[0,1]};
  for(const n of [-1,1]) assert.throws(()=>inspectRollEdit(protectedEdit,"a",n),/removed speech/i);
  assert.equal(inspectRollEdit(protectedEdit,"a").incoming.frame,30);
});
