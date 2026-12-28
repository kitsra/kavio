import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCatalog } from "../../packages/mcp/dist/index.js";
import { checkedAction, evaluateActions } from "./live-actions.mjs";

const call=(name,args)=>({function:{name,arguments:args}});
test("a model action is confined to the synthetic root and the reviewed edit surface",()=>{
  const edit={project:"original.json",baseRevision:"R1",filename:"first.json",
    operations:[{op:"trim_scene",id:"scene-001",start:0.5,end:3}]};
  const action=call("apply_edit",edit);
  assert.deepEqual(checkedAction([action]),{name:"apply_edit",args:edit});
  for (const change of [{project:"../outside.json"},{filename:"subdir/first.json"},{filename:"original.json"},
    {baseRevision:"file:///etc/hosts"},{operations:[...edit.operations,...edit.operations]},
    {operations:[{...edit.operations[0],op:"remove_scene"}]},{operations:[{...edit.operations[0],end:86400}]},
    {overwrite:true}]) {
    assert.throws(()=>checkedAction([call("apply_edit",{...edit,...change})]),/action-schema/);
  }
  for(const name of ["read_transcript","run_command","create_video_proxy","constructor"])
    assert.throws(()=>checkedAction([call(name,{})]),/action-schema/);
  assert.throws(()=>checkedAction([]),/one-action/);
  assert.throws(()=>checkedAction([action,action]),/one-action/);
});

test("rejected action feedback identifies the bad field without echoing supplied paths",()=>{
  const args={filename:"first.mp4",project:"first.json",baseRevision:"R2",expectedSha256:"H1",
    frames:[0,59],folder:"first-board"};
  assert.equal(checkedAction([call("storyboard_edit",args)]).name,"storyboard_edit");
  assert.throws(()=>checkedAction([call("storyboard_edit",{...args,folder:"/private/location"})]),error=>{
    assert.equal(error.issues[0].field,"folder");
    assert.ok(!JSON.stringify(error.issues).includes("private"));
    return true;
  });
});

async function run(t,actions,observe=()=>{},before=()=>{}) {
  const root=await mkdtemp(join(tmpdir(),"kavio-action-test-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {tools}=createCatalog({editRoot:root});
  const dispatched=[];
  const model={predict:async (messages,tools)=>{
    observe(messages,tools);
    const action=actions.shift();
    if(action==="finish") return {calls:[],finished:true};
    return {calls:action===null?[]:[action??call("finish",{})]};
  }};
  const loop=await evaluateActions(model,root,async(name,args,limited)=>{
    dispatched.push(name);
    await before(root,name,args);
    if(limited) return {content:[{text:JSON.stringify({workflows:{"render-video":{ready:false,blockers:["ffmpeg","ffprobe"]}}})}]};
    const result=await tools.find(t=>t.name===name).handler(args);
    return {isError:!result.ok,content:[{text:JSON.stringify(result.ok?result.data:result.errors)}]};
  },tools.map(t=>t.name));
  return {...loop,dispatched};
}

function sequence() {
  const steps=[call("doctor_edit",{}),call("switch_path",{missing:["ffmpeg","ffprobe"]}),call("doctor_edit",{}),
    call("ingest_edit",{project:"original.json",recordings:["take.mp4"],noSpeech:true,fps:24}),
    call("identify_edit",{project:"original.json",baseRevision:"R1"})];
  for(const [turn,label] of ["first","second"].entries()) {
    const project=turn?"first.json":"original.json";
    if(turn) steps.push(call("inspect_edit",{project}));
    const edit={project,baseRevision:"R"+(turn+1),operations:[{id:"scene-001",
      op:turn?"set_scene_range":"trim_scene",start:turn?0:0.5,end:turn?2.5:3}]};
    const output={project:label+".json",filename:label+".mp4",baseRevision:"R"+(turn+2)};
    const review={...output,expectedSha256:"H"+(turn+1)};
    steps.push(call("plan_edit",edit),call("apply_edit",{...edit,filename:output.project}),
      call("render_edit",{...output,expectedSourceDigest:"S1"}),call("audit_edit_export",review),
      call("storyboard_edit",{...review,folder:label+"-board",frames:[0,59]}),call("finish",{}));
  }
  return steps;
}

test("wrong diagnosis and arbitrary actions cannot reach the ready profile",async t=>{
  const steps=sequence();
  steps[1]=call("switch_path",{missing:["ffmpeg"]});
  const result=await run(t,[call("read_transcript",{}),...steps]);
  assert.equal(result.prediction.failure,"diagnosis");
  assert.deepEqual(result.dispatched,["doctor_edit"]);
});

const e2e={skip:process.env.KAVIO_EDITOR_E2E!=="1"};
test("a rejected action can be retried, with every saved output independently decoded",e2e,async t=>{
  const steps=sequence();
  const board=steps.findIndex(s=>s.function.name==="storyboard_edit");
  steps.splice(board,0,call("storyboard_edit",{...steps[board].function.arguments,frames:[0,15,59]}));
  steps.splice(board+2,1,null,"finish");
  const result=await run(t,steps);
  assert.equal(result.prediction.status,"passed",result.prediction.failure);
  assert.equal(result.prediction.rows[board+2].code,"one-action");
  assert.equal(result.prediction.rows[board].code,"action-schema");
  assert.deepEqual(result.edits.map(e=>[e.firstFrame,e.lastFrame]),[[12,71],[0,59]]);
  assert.equal(result.dispatched.filter(n=>n==="storyboard_edit").length,2);
});
test("an unpreviewed change and an early finish both fail closed",e2e,async t=>{
  const steps=sequence();
  const apply=steps.find(s=>s.function.name==="apply_edit");
  apply.function.arguments.operations=[{op:"trim_scene",start:0,end:2.5,id:"scene-001"}];
  const failed=await run(t,steps);
  assert.equal(failed.prediction.failure,"preview");
  assert.ok(!failed.dispatched.includes("apply_edit"));
  assert.equal((await run(t,[call("finish",{})])).prediction.failure,"incomplete");
  assert.equal((await run(t,["finish"])).prediction.failure,"incomplete");
});
test("an invalid restoration returns corrective feedback before a model-selected retry",e2e,async t=>{
  const steps=sequence();
  const follow=steps.findIndex(s=>s.function.name==="inspect_edit")+1;
  const args=structuredClone(steps[follow].function.arguments);
  args.operations[0].op="trim_scene";
  steps.splice(follow,0,call("plan_edit",{...args,project:"original.json"}),call("plan_edit",args));
  let hint;
  const result=await run(t,steps,messages=>{
    const last=JSON.parse(messages.at(-1).content).history?.at(-1)?.result;
    if(last?.error==="INVALID_EDIT") hint=last.message;
  });
  assert.equal(result.prediction.rows[follow].code,"inspection");
  assert.equal(result.dispatched.filter(n=>n==="plan_edit").length,3);
  assert.match(hint,/set_scene_range/);
  assert.equal(result.prediction.status,"passed",result.prediction.failure);
  assert.ok(!JSON.stringify(result).includes(hint));
});

test("wrong digest handles never reach a media review tool",e2e,async t=>{
  const steps=sequence();
  steps.find(s=>s.function.name==="audit_edit_export").function.arguments.expectedSha256="H2";
  const result=await run(t,steps);
  assert.equal(result.prediction.failure,"unknown-handle");
  assert.ok(!result.dispatched.includes("audit_edit_export"));
});

test("switching profiles requires a new successful diagnosis before dispatch",async t=>{
  const steps=sequence();
  const result=await run(t,[steps[0],steps[1],steps[3],call("finish",{})]);
  assert.equal(result.prediction.rows[2].code,"not-ready");
  assert.deepEqual(result.dispatched,["doctor_edit"]);
  assert.equal(result.prediction.failure,"incomplete");
});

test("a successful save consumes the write grant even for another valid preview",e2e,async t=>{
  const steps=sequence();
  steps.splice(steps.findIndex(s=>s.function.name==="render_edit"),0,steps.find(s=>s.function.name==="plan_edit"));
  const result=await run(t,steps);
  assert.equal(result.prediction.failure,"grant");
  assert.equal(result.dispatched.filter(n=>n==="plan_edit").length,1);
  assert.equal(result.dispatched.filter(n=>n==="apply_edit").length,1);
});

test("an export cannot be replaced after either review has begun",e2e,async t=>{
  const steps=sequence();
  steps.splice(steps.findIndex(s=>s.function.name==="storyboard_edit"),0,steps.find(s=>s.function.name==="render_edit"));
  const result=await run(t,steps);
  assert.equal(result.prediction.failure,"render-binding");
  assert.equal(result.dispatched.filter(n=>n==="render_edit").length,1);
  assert.equal(result.dispatched.filter(n=>n==="audit_edit_export").length,1);
});

test("the model must observe a source handle and supply it on both turns",e2e,async t=>{
  const steps=sequence();
  const identify=steps.findIndex(s=>s.function.name==="identify_edit");
  steps.splice(identify,0,steps[identify+1]);
  const render=steps.findIndex(s=>s.function.name==="render_edit");
  const {expectedSourceDigest,...unpinned}=steps[render].function.arguments;
  steps.splice(render,0,call("render_edit",unpinned));
  const result=await run(t,steps);
  assert.equal(result.prediction.status,"passed",result.prediction.failure);
  assert.equal(result.prediction.rows[identify].code,"unidentified");
  assert.equal(result.prediction.rows[render].code,"action-schema");
  assert.equal(result.dispatched.filter(n=>n==="identify_edit").length,1);
  assert.equal(result.dispatched.filter(n=>n==="render_edit").length,2);
  assert.match(result.edits[0].sourceDigest,/^[a-f0-9]{64}$/);
  assert.equal(result.edits[0].sourceDigest,result.edits[1].sourceDigest);
});

test("a changed recording stops the follow-up without a new approval or output",e2e,async t=>{
  let output;
  const result=await run(t,sequence(),undefined,async(root,name,args)=>{
    if (name==="render_edit" && args.filename==="second.mp4") {
      output=join(root,args.filename);
      await appendFile(join(root,"take.mp4"),"changed");
    }
  });
  assert.equal(result.prediction.failure,"source-mismatch");
  assert.equal(result.prediction.rows.at(-1).code,"SOURCE_MISMATCH");
  assert.equal(result.edits.length,1);
  assert.equal(result.dispatched.filter(n=>n==="identify_edit").length,1);
  await assert.rejects(stat(output),{code:"ENOENT"});
});

test("valid storyboard boundaries cannot hide a cut that shortened both edges",e2e,async t=>{
  const steps=sequence();
  for (const step of steps.slice(0,steps.findIndex(s=>s.function.name==="finish"))) {
    const {name,arguments:args}=step.function;
    if (name==="plan_edit" || name==="apply_edit") args.operations[0].end=2.5;
    if (name==="storyboard_edit") args.frames=[0,47];
  }
  const result=await run(t,steps);
  assert.equal(result.prediction.failure,"duration");
  assert.ok(result.dispatched.includes("storyboard_edit"));
  assert.equal(result.edits.length,0);
});

test("invented approval handles never reach the renderer",e2e,async t=>{
  const steps=sequence();
  steps.find(s=>s.function.name==="render_edit").function.arguments.expectedSourceDigest="S2";
  const result=await run(t,steps);
  assert.equal(result.prediction.failure,"unknown-handle");
  assert.ok(!result.dispatched.includes("render_edit"));
});

test("discarding a preview allows a revised plan to be saved without writing the first",e2e,async t=>{
  const steps=sequence();
  const index=steps.findIndex(s=>s.function.name==="plan_edit");
  const wrong=structuredClone(steps[index]);
  wrong.function.arguments.operations[0].end=2.5;
  steps.splice(index,0,wrong,call("discard_preview",{}));
  const result=await run(t,steps);
  assert.equal(result.prediction.status,"passed",result.prediction.failure);
  assert.equal(result.prediction.rows[index+1].tool,"discard_preview");
  assert.ok(!result.dispatched.includes("discard_preview"));
  assert.equal(result.dispatched.filter(n=>n==="plan_edit").length,3);
  assert.equal(result.edits[0].lastFrame,71);
});

test("the model can correct an invented scene ID using only the current inspection",e2e,async t=>{
  const steps=sequence();
  const index=steps.findIndex(s=>s.function.name==="plan_edit");
  const wrong=structuredClone(steps[index]);
  wrong.function.arguments.operations[0].id="invented";
  steps.splice(index,0,wrong);
  let corrected=false;
  const result=await run(t,steps,(messages,tools)=>{
    const {history,currentState}=JSON.parse(messages.at(-1).content);
    for(const tool of tools.filter(t=>["plan_edit","apply_edit"].includes(t.function.name))) {
      const ids=tool.function.parameters.properties.operations.items.properties.id.enum;
      assert.deepEqual(ids,currentState.inspected?.scenes.map(scene=>scene.id));
    }
    if(history?.at(-1)?.result?.allowedIds) {
      assert.deepEqual(history.at(-1).result.allowedIds,["scene-001"]);
      corrected=true;
    }
  });
  assert.equal(result.prediction.status,"passed",result.prediction.failure);
  assert.ok(corrected);
  assert.equal(result.prediction.rows[index].code,"unknown-scene");
  assert.equal(result.dispatched.filter(n=>n==="plan_edit").length,2);
});

test("the observed frame bound corrects an off-by-one storyboard without a second export",e2e,async t=>{
  const steps=sequence();
  const index=steps.findIndex(s=>s.function.name==="storyboard_edit");
  const wrong=structuredClone(steps[index]);
  wrong.function.arguments.frames=[0,60];
  steps.splice(index,0,wrong);
  let feedback;
  const result=await run(t,steps,messages=>{
    const last=JSON.parse(messages.at(-1).content).history?.at(-1)?.result;
    if(last?.error==="FRAME_UNAVAILABLE") feedback=last.message;
  });
  assert.equal(result.prediction.status,"passed",result.prediction.failure);
  assert.match(feedback,/zero.*minus one/);
  assert.equal(result.dispatched.filter(n=>n==="render_edit").length,2);
  assert.equal(result.prediction.rows[index].code,"FRAME_UNAVAILABLE");
});

test("preview review retains retry feedback without replaying earlier proposals",e2e,async t=>{
  const steps=sequence();
  const index=steps.findIndex(s=>s.function.name==="apply_edit");
  const invalid=structuredClone(steps[index]);
  invalid.function.arguments.filename="unexpected.json";
  steps.splice(index,0,invalid);
  const reviews=[];
  const result=await run(t,steps,messages=>{
    const state=JSON.parse(messages.at(-1).content);
    if(state.preview) reviews.push(state);
  });
  assert.equal(result.prediction.status,"passed",result.prediction.failure);
  assert.equal(reviews.length,3);
  assert.equal(reviews[0].history,undefined);
  assert.equal(reviews[1].history.length,1);
  assert.equal(reviews[1].history[0].issues[0].field,"filename");
  assert.deepEqual(reviews[1].preview,reviews[0].preview);
  assert.equal(reviews[2].history,undefined);
  assert.equal(result.dispatched.filter(n=>n==="apply_edit").length,2);
});

test("the export context starts at the saved sibling and retains its approval",e2e,async t=>{
  const savedProjects=new Set();
  const result=await run(t,sequence(),(messages,tools)=>{
    const {history,currentState:state}=JSON.parse(messages.at(-1).content);
    if (!state.saved) return;
    savedProjects.add(state.saved.project);
    assert.equal(state.sourceDigest,"S1");
    for (const tool of tools) {
      const fields=tool.function.parameters.properties;
      if (fields.project) assert.deepEqual(fields.project.enum,[state.saved.project]);
      if (fields.baseRevision) assert.deepEqual(fields.baseRevision.enum,[state.saved.revision]);
      if (fields.expectedSha256 && state.rendered) assert.deepEqual(fields.expectedSha256.enum,[state.rendered.sha256]);
    }
    assert.ok(!history.some(event=>event.name==="apply_edit"));
    assert.equal(state.inspected,undefined);
    assert.ok(!history.some(event=>event.name==="plan_edit"));
  });
  assert.equal(result.prediction.status,"passed",result.prediction.failure);
  assert.deepEqual([...savedProjects],["first.json","second.json"]);
});
