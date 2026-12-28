import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectEdit, planEdits, applyEdits, validateProject } from "@kitsra/kavio-render/editor";
import { reviewHtml } from "../editor/project.mjs";
import { runCli } from "./helpers/run-cli.mjs";

const project={version:1,width:160,height:90,fps:30,duration:2,source:"tone.mp4",audio:true,
  words:[{word:"um",start:0.25,end:0.75}],captions:false,
  scenes:[{id:"first",start:0,end:1},{id:"repeat",start:0,end:1}]};
const patch=(controls,id="first")=>({op:"set_scene_audio",id,controls});
const request=(input,...operations)=>({baseRevision:inspectEdit(input).revision,operations});
const edit=(input,...ops)=>applyEdits(input,request(input,...ops));
const ramp=[{frame:0,value:0},{frame:30,value:1}];
const controls={audioGain:0.5,audioPan:-1,audioMuted:true,audioEnvelope:ramp};

test("scene controls patch one occurrence, preserve omitted values and reset individual fields",()=>{
  const plan=planEdits(project,request(project,patch(controls)));
  assert.deepEqual(plan.summary.diff.sceneAudioChanged,["first"]);
  assert.deepEqual(plan.summary.estimatedInvalidatedScenes,["first"]);
  assert.equal(plan.document.audio[0].volume,0);
  assert.equal(plan.document.audio[1].volume ?? 1,1);
  assert.deepEqual(plan.project.scenes[1],project.scenes[1]);
  const inspected=inspectEdit(plan.project);
  assert.deepEqual(inspected.scenes[0].audioEnvelope,ramp);
  inspected.scenes[0].audioEnvelope[0].value=1;
  assert.equal(plan.project.scenes[0].audioEnvelope[0].value,0);
  const restored=planEdits(plan.project,request(plan.project,patch({audioMuted:null})));
  assert.equal(restored.document.audio[0].volume,0.5);
  assert.equal(restored.document.audio[0].pan,-1);
  assert.deepEqual(restored.document.audio[0].volumeEnvelope,ramp);
  assert.deepEqual(edit(restored.project,patch({audioGain:null,audioPan:null,audioEnvelope:null})),project);
  assert.throws(()=>applyEdits(plan.project,request(project,patch({audioMuted:false}))),{code:"STALE_REVISION"});
  const unchanged=planEdits(project,request(project,patch({audioPan:1}),patch({audioPan:null})));
  assert.deepEqual(unchanged.summary.estimatedInvalidatedScenes,[]);
  assert.equal(unchanged.summary.revision,inspectEdit(project).revision);
});

test("invalid scene audio rejects the entire batch with its operation index",()=>{
  const before=structuredClone(project);
  for (const bad of [null,{},[],{gain:1},{audioMuted:1},{audioPan:1.1},{audioGain:-0.01},
    {audioEnvelope:[]},{audioGain:undefined},{audioEnvelope:[{frame:31,value:1}]},
    {audioEnvelope:[...ramp,...ramp]},{audioEnvelope:[{frame:1,value:0,path:"unknown"}]}])
    assert.throws(()=>edit(project,patch({audioMuted:true}),patch(bad)),e=>
      e.code==="INVALID_EDIT" && e.message.startsWith("operations[1]"));
  assert.deepEqual(project,before);
  const keys=Array.from({length:64},(_,frame)=>({frame,value:1}));
  const full={...project,duration:3,scenes:Array.from({length:8},(_,i)=>({id:String(i),start:0,end:3,audioEnvelope:keys}))};
  validateProject(full);
  assert.throws(()=>edit(full,{op:"duplicate_scene",id:"0"}),/512/);
  assert.throws(()=>edit(full,{op:"split_scene",id:"0",frame:20}),/512/);
});

test("split, join, word removal and range edits keep scene-local gain at the retained frames",()=>{
  const source=edit(project,patch(controls));
  const split=edit(source,{op:"split_scene",id:"first",frame:12});
  assert.deepEqual(split.scenes[0].audioEnvelope,[ramp[0],{frame:12,value:0.4}]);
  assert.deepEqual(split.scenes[1].audioEnvelope,[{frame:0,value:0.4},{frame:18,value:1}]);
  assert.deepEqual(edit(split,{op:"join_scene",id:"first"}),source);
  assert.throws(()=>edit(split,patch({audioEnvelope:ramp.slice(0,1)},"scene-copy-1"),
    {op:"join_scene",id:"first"}),/jump/);
  const removed=edit(source,{op:"remove_words",indexes:[0]});
  // The selected word begins halfway into frame 7, so frame 6 is the last safe picture.
  assert.deepEqual(removed.scenes[0].audioEnvelope,[ramp[0],{frame:7,value:7/30}]);
  assert.deepEqual(removed.scenes[1].audioEnvelope,[{frame:0,value:23/30},{frame:7,value:1}]);
  const range=edit(source,{op:"extract_range",atFrame:6,durationFrames:12});
  assert.deepEqual(range.scenes[1].audioEnvelope,[{frame:0,value:0.6},{frame:12,value:1}]);
  assert.equal(range.scenes[1].audioMuted,true);
  assert.deepEqual(edit(source,{op:"slip_scene",id:"first",deltaFrames:6}).scenes[0].audioEnvelope,ramp);
  const shortened=edit(source,{op:"ripple_in",id:"first",deltaFrames:6});
  const extended=edit(shortened,{op:"ripple_in",id:"first",deltaFrames:-6});
  assert.deepEqual(extended.scenes[0].audioEnvelope,[{frame:6,value:0.2},ramp[1]]);
});

test("CLI prediction and browser trim agree on curve interpolation and undo",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
    const cwd=await mkdtemp(join(tmpdir(),"kavio-scene-mix-"));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    const original=JSON.stringify(project);
    await writeFile(join(cwd,"edit.json"),original);
    const ops=request(project,patch(controls));
    await writeFile(join(cwd,"request.json"),JSON.stringify(ops));
    async function apply(...args) {
      const result=await runCli(["edit-apply","edit.json","--ops","request.json","--json",...args],{cwd});
      assert.equal(result.status,0,result.stdout);
      return JSON.parse(result.stdout);
    }
    const plan=await apply("--dry-run");
    assert.deepEqual(plan.diff.sceneAudioChanged,["first"]);
    assert.equal((await apply("--out","saved.json")).revision,plan.revision);
    const saved=JSON.parse(await readFile(join(cwd,"saved.json")));
    assert.deepEqual(saved,applyEdits(project,ops));
    assert.equal(await readFile(join(cwd,"edit.json"),"utf8"),original);
    const file=join(cwd,"review.html");
    await writeFile(file,await reviewHtml(saved));
    const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const browser=await chromium.launch({headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    async function download() {
      const pending=page.waitForEvent("download");
      await page.locator("#download").click();
      const p=JSON.parse(await readFile(await (await pending).path(),"utf8"));
      validateProject(p);
      return p.scenes;
    }
    await page.locator("#in").fill("0.4");
    await page.locator("#in").blur();
    assert.deepEqual(await download(),edit(saved,{op:"trim_scene",id:"first",start:0.4,end:1}).scenes);
    await page.locator("#undo").click();
    assert.deepEqual(await download(),saved.scenes);
    await page.locator("#redo").click();
    assert.equal((await download())[0].audioEnvelope[0].value,0.4);
  });

test("a cached revision silences only the selected use of a repeated recording",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
    const {execFileSync}=await import("node:child_process");
    const {renderEdit}=await import("../../render/editor/incremental.mjs");
    const cwd=await mkdtemp(join(tmpdir(),"kavio-repeated-mix-"));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    const path=join(cwd,project.source);
    execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=s=160x90:r=30:d=2",
      "-f","lavfi","-i","sine=frequency=600:sample_rate=48000:duration=2","-c:v","libx264","-c:a","aac",path]);
    const render=(p,name)=>renderEdit(p,path,join(cwd,"cache"),join(cwd,name+".mp4"));
    await render(project,"original");
    const plan=planEdits(project,request(project,patch({audioMuted:true})));
    const revised=await render(plan.project,"muted");
    assert.deepEqual(revised.rendered,plan.summary.estimatedInvalidatedScenes);
    assert.deepEqual(revised.reused,["repeat"]);
    const pcm=execFileSync("ffmpeg",["-v","error","-i",revised.output,"-map","0:a:0","-ac","1","-ar","48000","-f","s16le","-"]);
    function peak(frame) {
      let max=0;
      for(let i=frame*1600;i<(frame+1)*1600;i++) max=Math.max(max,Math.abs(pcm.readInt16LE(2*i)));
      return max;
    }
    assert.ok(peak(15)<8);
    assert.ok(peak(45)>2500);
    const restored=await render(edit(plan.project,patch({audioMuted:null})),"restored");
    assert.deepEqual(restored.reused,["first","repeat"]);
    assert.deepEqual(restored.rendered,[]);
  });
