// The model selects one action at a time. Restrict its authority to a fixed
// synthetic workspace. The evaluator never supplies the expected edit ranges.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { localModel } from "./local-planner.mjs";
import { makeRecording } from "../../scripts/editor-host-loop.mjs";
import { verify } from "./cuts.mjs";

export const briefs = [
  "Check readiness. If media tools are unavailable, diagnose and recover using the alternate PATH. Create original.json from take.mp4 (3 seconds, 24 fps, no speech). Remove the opening half second and keep everything else. Save first.json and first.mp4.",
  "Inspect the saved first.json. Restore the opening and remove only the final half second of the original recording instead. Save second.json and second.mp4."
];
const instructions = `You control a video editor. Choose ONE next action. Use the actual results in history.
Check readiness after changing PATH. Only the render-video workflow matters. Never install anything.
Always read the current scene and revision (ingest returns both). Start and end are absolute source timestamps. End is exclusive, never the duration. Preserve every edge the user did not ask to change.
Before the first preview, call identify_edit on the ingested project. Keep its sourceDigest for BOTH exports. Pass this handle as expectedSourceDigest to render_edit. Never refresh it after a mismatch.
trim_scene only shortens. set_scene_range can also restore previously trimmed footage.
Use a single operation. Preview it with plan_edit before apply_edit. Check both edges against the request. If the preview is wrong, discard_preview before replanning. Once the preview matches, call apply_edit with the same project, revision and operations and a new filename. Never repeat an identical successful preview. Correct any errors before retrying. Render the saved sibling.
For each export verify audio and timestamps with audit_edit_export AND decode the first and last frame
with storyboard_edit in a new folder. Use the render digest for both. Frame numbering starts at zero. Request exactly two indexes, the first and last only.
Choose finish only after both checks succeed. Revision and hash handles stand for exact opaque tokens.`;
const object = properties => ({type:"object",properties,required:Object.keys(properties),additionalProperties:false});
const choice = (...values) => ({type:"string",enum:values});
const list = (items,count) => ({type:"array",items,minItems:count,maxItems:count});
const project = choice("original.json","first.json","second.json");
const baseRevision = choice("R1","R2","R3");
const seconds = {type:"number",minimum:0,maximum:3};
const edit = {project,baseRevision,operations:list(object({op:choice("trim_scene","set_scene_range"),
  id:{type:"string",pattern:"^[a-zA-Z0-9_-]{1,48}$"},start:seconds,end:seconds}),1)};
const output = {project,baseRevision,filename:choice("first.mp4","second.mp4")};
const review = {...output,expectedSha256:choice("H1","H2")};
const actions = {
  doctor_edit:["Check readiness on the current PATH.",{}],
  switch_path:["Report the exact missing render-video blockers and switch to the other preconfigured PATH.",
    {missing:{type:"array",items:choice("ffmpeg","ffprobe","renderer","chromium","node","mp4"),minItems:1,maxItems:6,uniqueItems:true}}],
  ingest_edit:["Create a project. Returns the inspection.",{project:choice("original.json"),recordings:list(choice("take.mp4"),1),fps:{type:"integer",enum:[24]},noSpeech:{type:"boolean",enum:[true]}}],
  inspect_edit:["Inspect an existing project.",{project}],
  identify_edit:["Identify the original recording once. Returns the sourceDigest for both turns.",{project,baseRevision}],
  plan_edit:["Preview retained source start and exclusive end after identifying the recording. Keep unchanged edges at their original timestamps.",edit],
  discard_preview:["Reject the current preview to plan a different edit. No files are changed.",{}],
  apply_edit:["Save the previewed operations to a new sibling.",{...edit,filename:choice("first.json","second.json")}],
  render_edit:["Export the saved project using the approved sourceDigest.",
    {...output,expectedSourceDigest:{type:"string",pattern:"^S[1-9][0-9]?$"}}],
  audit_edit_export:["Audit the exported recording.",review],
  storyboard_edit:["Decode exactly two frame indexes. frames is a two-element list of integers, first and last only.",{...review,folder:choice("first-board","second-board"),frames:list({type:"integer",minimum:0,maximum:71},2)}],
  finish:["Complete the current turn.",{}],
};
const mcp=createRequire(new URL("../../packages/mcp/package.json",import.meta.url));
const Ajv=createRequire(mcp.resolve("@modelcontextprotocol/sdk/server/index.js"))("ajv").default;
const ajv=new Ajv({allErrors:true});
const tools=Object.entries(actions).map(([name,[description,properties]])=>({
  type:"function",function:{name,description,parameters:object(properties)}
}));
// A saved sibling consumes this turn's one write grant. Keep both review
// orders, inspection, readiness, export and completion available.
const previewTools=tools.filter(t=>["apply_edit","discard_preview","finish"].includes(t.function.name));
const planningTools=tools.filter(t=>t.function.name!=="discard_preview");
const reviewTools=planningTools.filter(t=>!["ingest_edit","identify_edit","plan_edit","apply_edit"].includes(t.function.name));
const identifiedTools=planningTools.filter(t=>t.function.name!=="identify_edit");
const validators=new Map(tools.map(t=>[t.function.name,ajv.compile(t.function.parameters)]));

// This benchmark permits one operation per batch. Only IDs from the current
// input inspection can be addressed. Never mutate the shared tool catalog.
function scopedTools(catalog,inspection,saved,rendered) {
  if (!inspection) return catalog;
  const ids=inspection.scenes.map(s=>s.id);
  return catalog.map(tool=>{
    // After saving, the sole authorized project is the newly written
    // sibling. Keep the actual choice and validation on the request path.
    if (saved && tool.function.parameters.properties.project) {
      const scoped=structuredClone(tool);
      const fields=scoped.function.parameters.properties;
      fields.project=choice(saved.project);
      if (fields.baseRevision) fields.baseRevision=choice(saved.revision);
      if (rendered && fields.expectedSha256) fields.expectedSha256=choice(rendered.sha256);
      return scoped;
    }
    if (!["plan_edit","apply_edit"].includes(tool.function.name)) return tool;
    const scoped=structuredClone(tool);
    scoped.function.parameters.properties.operations.items.properties.id=choice(...ids);
    return scoped;
  });
}

export function checkedAction(calls) {
  if (!Array.isArray(calls) || calls.length!==1) throw Error("one-action");
  const {name,arguments:args}=calls[0].function;
  const validate=validators.get(name);
  if (!validate?.(args)) {
    const issues=(validate?.errors??[]).slice(0,6).map(error=>({
      field:error.keyword==="required" ? error.params.missingProperty :
        error.instancePath.split("/")[1] || "arguments",
      issue:error.keyword,detail:error.message
    }));
    throw Object.assign(new Error("action-schema"),{issues});
  }
  return {name,args};
}

export async function liveActions(modelName,media,invoke,names) {
  const model=await localModel(modelName,false);
  const loop=await evaluateActions(model,media,invoke,names);
  if (loop.prediction.status==="failed") process.exitCode=1;
  return loop;
}

export async function evaluateActions(model,media,invoke,names) {
  const rows=[], edits=[];
  const report={model:model.metadata,mode:"local-action-loop",rows,status:"failed"};
  const file=name=>join(media,name);
  const tokens=new Map();
  function handle(value,prefix) {
    assert.match(value,/^[0-9a-f]{64}$/);
    for(const [key,v] of tokens) if(key.startsWith(prefix) && v===value) return key;
    const key=prefix+([...tokens.keys()].filter(k=>k.startsWith(prefix)).length+1);
    tokens.set(key,value);
    return key;
  }
  const snapshots=new Map();
  const preserve=async name=>snapshots.set(name,await readFile(file(name)));
  let limited=true, blockers, ready=false, previous, sourceDigest;
  try {
    makeRecording(media);
    await preserve("take.mp4");
    const sha=value=>createHash("sha256").update(value).digest("hex");
    const expected=sha(JSON.stringify(["kavio-sources-v1",sha(snapshots.get("take.mp4"))]));
    for(let turn=0;turn<2;turn++) {
      const history=[];
      let inspected, plan, saved, saveIndex, rendered, audited=false, decoded=false, finished=false;
      const input=turn?"first.json":"original.json", label=turn?"second":"first";
      for(let step=0;step<18;step++) {
        const row={turn,step};
        rows.push(row);
        const start=performance.now();
        // Treat each saved sibling as the working copy. Avoid mixing a stale
        // inspection and its token with the new project during review.
        const available=saved?reviewTools:plan?previewTools:sourceDigest?identifiedTools:planningTools;
        // A preview decision needs the current input and proposed result.
        // Keep obsolete proposals and earlier transport errors out of this comparison.
        const reviewing=plan && !saved;
        const state=reviewing ? {
          previous,currentRequest:briefs[turn],currentState:{inspected},
          preview:{arguments:plan.args,proposedScenes:plan.proposed,frames:plan.frames},
          ...(history.length>plan.historySize && {history:history.slice(plan.historySize)}),
          instruction:"If the proposed source intervals match the request, save with apply_edit. Copy the preview arguments and add filename. Otherwise choose discard_preview."
        } : saved ? {
          request:briefs[turn],history:history.slice(saveIndex+1),
          currentState:{ready,sourceDigest,saved,rendered,audited,decoded},
          instruction:"The requested edit is already saved. Complete only the remaining export and review work. Do not edit again."
        } : {
          previous,currentRequest:briefs[turn],history,
          currentState:{ready,sourceDigest,inspected,audited,decoded},
          instruction:"Choose the next unfinished action for this request. Do not repeat completed work."
        };
        const result=await model.predict([{role:"system",content:reviewing
          ? "Review one video edit. Compare the proposed scene with the user request. Start and end are absolute source seconds. Choose one action."
          : saved ? "Export the saved project using its revision and the approved sourceDigest as expectedSourceDigest. Audit the exported file and decode the first and last frames in a new storyboard folder. Both checks require the exported sha256. Number frames from zero. Choose one action. Finish only when both checks succeeded."
          : instructions},{role:"user",content:JSON.stringify(state)}],scopedTools(available,inspected,saved,rendered));
        Object.assign(row,{inputTokens:result.inputTokens,outputTokens:result.outputTokens,elapsedMs:Math.round(performance.now()-start)});
        if (result.calls.length===0 && result.finished) {
          row.tool="finish";
          row.form="text";
          assert.ok(audited && decoded,"incomplete");
          finished=true;
          break;
        }
        const proposed=result.calls?.[0]?.function?.name;
        row.tool=validators.has(proposed)?proposed:"unknown";
        if(process.env.KAVIO_AGENT_TRACE==="1")
          console.error("turn",turn+1,"step",step+1,row.tool);
        let chosen;
        try {
          chosen=checkedAction(result.calls);
        } catch(error) {
          if (!["action-schema","one-action"].includes(error.message)) throw error;
          row.code=error.message;
          row.issues=error.issues;
          history.push({turn,name:row.tool,rejected:row.code,issues:row.issues,
            instruction:"No action taken. Call one tool, including finish when complete. Use only declared arguments and enum values."});
          continue;
        }
        const {name,args}=chosen;
        assert.ok(available.some(t=>t.function.name===name),"grant");
        const event={turn,name,args};
        history.push(event);
        row.args=args;
        if(name==="finish") {
          assert.ok(audited && decoded,"incomplete");
          finished=true;
          break;
        }
        if(name==="discard_preview") {
          plan=undefined;
          event.result="Preview discarded. No edit was saved.";
          continue;
        }
        if(name==="switch_path") {
          assert.ok(limited && blockers?.includes("ffmpeg"),"no-diagnosis");
          assert.deepEqual([...args.missing].sort(),[...blockers].sort(),"diagnosis");
          limited=false;
          event.result="PATH changed";
          continue;
        }
        assert.ok(names.includes(name),"undiscovered");
        if (name!=="doctor_edit" && !ready) {
          row.code="not-ready";
          event.result={rejected:"No action taken. Check readiness on this PATH first."};
          continue;
        }
        const params={...args};
        for(const key of ["baseRevision","expectedSha256","expectedSourceDigest"]) if(key in params) {
          assert.ok(tokens.has(params[key]),"unknown-handle");
          params[key]=tokens.get(params[key]);
        }
        if(name==="inspect_edit" && saved && args.project!==saved.project) {
          row.code="inspection";
          event.result={rejected:"Only the newly saved project is available during export. No action taken."};
          continue;
        }
        if(name==="ingest_edit") assert.ok(!turn && !snapshots.has(input),"ingest");
        if(name==="identify_edit" || name==="plan_edit" || name==="apply_edit") {
          if (!inspected || args.project!==input || args.baseRevision!==inspected.revision) {
            row.code="inspection";
            event.result={rejected:"Project and revision must match the inspected input for this turn. No action taken."};
            continue;
          }
          if(name!=="identify_edit" && !sourceDigest) {
            row.code="unidentified";
            event.result={rejected:"Identify the original recording before previewing edits. No action taken."};
            continue;
          }
          if(name!=="identify_edit" && !inspected.scenes.some(scene=>scene.id===args.operations[0].id)) {
            row.code="unknown-scene";
            event.result={rejected:"Choose an id from the inspected scenes. No action taken.",
              allowedIds:inspected.scenes.map(scene=>scene.id)};
            continue;
          }
          if(name==="apply_edit") {
            const {filename,...batch}=args;
            assert.equal(filename,label+".json","sibling");
            assert.deepEqual(batch,plan?.args,"preview");
          }
        }
        if(name==="render_edit") assert.ok(sourceDigest && args.expectedSourceDigest===sourceDigest && !rendered && saved && args.project===label+".json" &&
          args.filename===label+".mp4" && args.baseRevision===saved.revision,"render-binding");
        if(name==="audit_edit_export" || name==="storyboard_edit") {
          assert.ok(rendered && args.project===label+".json" && args.filename===label+".mp4" &&
            args.expectedSha256===rendered.sha256 && args.baseRevision===saved.revision,"review-binding");
        }
        const response=await invoke(name,params,limited,turn);
        const data=JSON.parse(response.content[0].text);
        if(response.isError) {
          row.code=String(data[0].code).match(/^[A-Z_]{1,64}$/)?.[0]??"error";
          if (row.code==="SOURCE_MISMATCH") throw Error("source-mismatch");
          // Keep the editor's corrective guidance for synthetic edit errors.
          // Raw messages stay out of the report.
          const guidance=(row.code==="INVALID_EDIT" && name==="plan_edit") ||
            (row.code==="FRAME_UNAVAILABLE" && name==="storyboard_edit");
          event.result={error:row.code,...(guidance && {message:data[0].message.slice(0,512)})};
          continue;
        }
        row.code="ok";
        if(name==="doctor_edit") {
          const workflow=data.workflows["render-video"];
          blockers=workflow.blockers;
          ready=!limited && workflow.ready;
          event.result={workflow:"render-video",...workflow};
          row.blockers=blockers;
        } else if(name==="ingest_edit" || name==="inspect_edit") {
          if(name==="ingest_edit") await preserve(input);
          event.result={project:args.project,revision:handle(data.revision,"R"),frames:data.frames,
            scenes:data.scenes.map(({id,start,end})=>({id,start,end}))};
          if(args.project===input) inspected=event.result;
        } else if(name==="identify_edit") {
          assert.equal(data.revision,params.baseRevision,"identity-revision");
          assert.equal(data.sourceDigest,expected,"identity-source");
          sourceDigest=handle(data.sourceDigest,"S");
          event.result={sourceDigest};
        } else if(name==="plan_edit") {
          event.result={preview:true,trimmed:data.diff.trimmed,frames:data.frames,
            guidance:"Preview complete. If both edges match the request, save with apply_edit using these same arguments plus filename."};
          const proposed=data.scenes.map(({id,start,end})=>({id,start,end}));
          plan={args,revision:data.revision,proposed,frames:data.frames,historySize:history.length};
        } else if(name==="apply_edit") {
          assert.equal(data.revision,plan.revision,"preview-mismatch");
          await preserve(args.filename);
          saveIndex=history.length-1;
          saved=event.result={project:args.filename,revision:handle(data.revision,"R"),saved:true};
        } else if(name==="render_edit") {
          assert.equal(data.revision,params.baseRevision,"render-revision");
          assert.equal(data.sourceDigest,expected,"render-source");
          await preserve(args.filename);
          rendered=event.result={frames:data.frames,sha256:handle(data.sha256,"H")};
        } else if(name==="audit_edit_export") {
          assert.ok(data.passed && data.sha256===params.expectedSha256,"audit");
          audited=true;
          event.result={passed:true};
        } else {
          assert.equal(data.sha256,params.expectedSha256,"digest");
          assert.deepEqual(data.samples.map(s=>s.frame),[0,rendered.frames-1],"storyboard");
          decoded=true;
          event.result={frames:data.samples.map(s=>s.frame)};
        }
      }
      assert.ok(finished,"step-limit");
      const firstFrame=turn?0:12;
      assert.equal(rendered.frames,60,"duration");
      const frames=verify(file(label+".mp4"),[[0,firstFrame,60]],false,{audioClock:true});
      previous={sourceSeconds:3,fps:24,project:saved.project,requestCompleted:true};
      edits.push({revision:tokens.get(saved.revision),sourceDigest:tokens.get(sourceDigest),firstFrame,lastFrame:firstFrame+frames-1,frames});
      for(const [path,bytes] of snapshots) assert.ok(bytes.equals(await readFile(file(path))),"overwritten");
    }
    report.status="passed";
  } catch(error) {
    report.failure=error.message.split("\n")[0].match(/^[a-z-]{1,40}$/)?.[0]??"execution-or-verification";
  }
  return {prediction:report,edits};
}
