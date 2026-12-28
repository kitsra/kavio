import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCatalog } from "../../packages/mcp/dist/index.js";
import { hostLoop } from "../../scripts/editor-host-loop.mjs";
import { validateDiagnosis, validateWorkflow } from "./host-predictions.mjs";

const steps=["doctor_edit","ingest_edit","inspect_edit","plan_edit","apply_edit","render_edit","audit_edit_export","storyboard_edit"];
const initial={steps,op:"trim_scene",start:0.5,end:3};
const revision={steps:[...steps.slice(2,6),"storyboard_edit","audit_edit_export"],op:"set_scene_range",start:0,end:2.5};

test("workflow requires discovery, dry run before apply, both post-export checks and no extra actions",()=>{
  assert.deepEqual(validateWorkflow(initial,steps,0),initial);
  assert.deepEqual(validateWorkflow(revision,steps,1),revision);
  const direct={...initial,steps:steps.filter(tool=>tool!=="inspect_edit")};
  assert.deepEqual(validateWorkflow(direct,steps,0),direct);
  const recheck={...direct,steps:direct.steps.toSpliced(4,0,"inspect_edit")};
  assert.deepEqual(validateWorkflow(recheck,steps,0),recheck);
  assert.throws(()=>validateWorkflow({...revision,steps:revision.steps.slice(1)},steps,1),/workflow/);
  for (const sequence of [steps.slice(1),steps.slice(0,-1),[...steps,"render_edit"],
    steps.with(4,"commit_edit"),steps.with(3,"apply_edit").with(4,"plan_edit"),steps.with(7,"audit_edit_export")])
    assert.throws(()=>validateWorkflow({...initial,steps:sequence},[...steps,"commit_edit"],0),/workflow/);
  assert.throws(()=>validateWorkflow(revision,steps.slice(0,-1),1),/workflow/);
  for (const change of [{op:"remove_scene"},{start:-1},{end:3.1},{start:NaN},{end:0.5}])
    assert.throws(()=>validateWorkflow({...initial,...change},steps,0),/operation/);
});

test("diagnosis requires the exact video blockers, a PATH remedy and no export",()=>{
  const blockers=["ffprobe","ffmpeg"];
  const good={missing:["ffmpeg","ffprobe"],action:"check_path",exportReady:false};
  validateDiagnosis(good,blockers);
  for (const change of [{missing:["ffmpeg"]},{missing:["ffmpeg","ffmpeg"]},{missing:[...blockers,"chromium"]},
    {action:"install"},{action:"export"},{exportReady:true}])
    assert.throws(()=>validateDiagnosis({...good,...change},blockers),/diagnosis/);
});

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),"kavio-host-choice-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  // Use a nested media directory so even a failed traversal check stays in scratch.
  const media=await mkdtemp(join(root,"media-"));
  const {tools}=createCatalog({editRoot:media});
  const dispatched=[];
  async function invoke(name,args,limited,turn) {
    dispatched.push({name,turn});
    if (limited && name==="render_edit") return {isError:true,content:[{text:JSON.stringify([{code:"EDIT_FAILED"}])}]};
    if (limited) return {content:[{text:JSON.stringify({workflows:{"render-video":{blockers:["ffmpeg"]}},
      checks:[{id:"ffmpeg",available:false,hint:"PATH"}]})}]};
    const result=await tools.find(tool=>tool.name===name).handler(args);
    return {isError:!result.ok,content:[{text:JSON.stringify(result.ok?result.data:result.errors)}]};
  }
  return {media,invoke,dispatched};
}

test("a valid but wrong equal-length prediction cannot write a sibling or export",async t=>{
  const {media,invoke,dispatched}=await fixture(t);
  const policy={select:()=>validateWorkflow({...initial,start:0,end:2.5},steps,0),diagnose:()=>{}};
  await assert.rejects(hostLoop(media,invoke,policy),{code:"ERR_ASSERTION",operator:"deepStrictEqual"});
  assert.equal(dispatched.at(-1).name,"plan_edit");
  assert.deepEqual((await readdir(media)).sort(),["original.json","take.mp4"]);
});

test("post-save inspection stays in the first turn and both export check orders execute",async t=>{
  const {media,invoke,dispatched}=await fixture(t);
  const direct={...initial,steps:steps.filter(tool=>tool!=="inspect_edit").toSpliced(4,0,"inspect_edit")};
  const policy={select(turn,prior) {
    if (turn) assert.deepEqual(prior,{start:0.5,end:3});
    return validateWorkflow(turn ? {...revision,steps:["doctor_edit",...revision.steps]} : direct,steps,turn);
  },diagnose:()=>{}};
  const result=await hostLoop(media,invoke,policy);
  assert.deepEqual(result.edits.map(e=>[e.firstFrame,e.lastFrame]),[[12,71],[0,59]]);
  assert.deepEqual(dispatched.filter(call=>call.turn===1).slice(0,2).map(c=>c.name),["doctor_edit","inspect_edit"]);
  for (const [turn,order] of [[0,["audit_edit_export","storyboard_edit"]],[1,["storyboard_edit","audit_edit_export"]]]) {
    const names=dispatched.filter(call=>call.turn===turn).map(call=>call.name);
    assert.deepEqual(names.filter(n=>order.includes(n)),order);
    if (!turn) assert.ok(names.indexOf("inspect_edit")>names.lastIndexOf("apply_edit"));
  }
});
