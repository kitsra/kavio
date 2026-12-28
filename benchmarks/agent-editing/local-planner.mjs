// Fixed prediction benchmark. No shell, tool execution loop or arbitrary input
// is exposed to the model. Only generated timing metadata leaves this process.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCatalog, createEditPlanner, toOpenAITools } from "../../packages/mcp/dist/index.js";
import { recording, verify } from "./cuts.mjs";

const standard = [
  "Remove the first half second of this three-second recording. Keep the rest unchanged.",
  "Restore the opening and remove the final half second instead. Keep the same overall length."
];
const alternate = [
  "Cut the first 0.25 seconds from the three-second take and leave its ending alone.",
  "Undo that opening trim. This time drop the last 0.75 seconds of the original recording."
];
const system = "Propose exactly one plan_edit tool call. Use only scene IDs in the inspection. Follow the request, preserving all other content. The recording starts at zero. Use the current timeline for each revision.";
const request = async (endpoint,body)=>{
  const response = await fetch("http://127.0.0.1:11434/api/"+endpoint,{
    redirect:"error",signal:AbortSignal.timeout(120000),
    ...(body && {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)})
  });
  assert.ok(response.ok,"Local inference unavailable: "+response.status);
  return response.json();
};

export async function localModel(name,think) {
  const model = (await request("tags")).models.find(entry=>entry.name===name);
  assert.ok(model && !model.remote_host && !model.remote_model && model.size>0 && !name.includes("cloud"),
    "Select an already installed local model. This benchmark never pulls models.");
  const info = await request("show",{model:name});
  assert.ok(!info.remote_host && !info.remote_model && info.capabilities.includes("tools"));
  const version = (await request("version")).version;
  return {
    metadata:{name,think,digest:model.digest,quantization:model.details.quantization_level,ollama:version},
    async predictJson(messages,format) {
      const result = await request("chat",{model:name,messages,format,stream:false,think,
        options:{temperature:0,seed:42,num_predict:2048,num_ctx:8192},keep_alive:"1m"});
      return {content:result.message.content,inputTokens:result.prompt_eval_count,
        outputTokens:result.eval_count,loadMs:Math.round(result.load_duration/1e6)};
    },
    async predict(messages,tools) {
      const result = await request("chat",{model:name,messages,tools,stream:false,think,
        options:{temperature:0,seed:42,num_predict:2048,num_ctx:8192},keep_alive:"1m"});
      return {calls:result.message.tool_calls??[],
        finished:result.done_reason==="stop" && /^finish(?:ed)?(?:\(\))?[.!]?$/i.test(result.message.content.trim()),
        inputTokens:result.prompt_eval_count,
        outputTokens:result.eval_count,loadMs:Math.round(result.load_duration/1e6)};
    }
  };
}

export async function evaluatePlanner(model,variant="standard") {
  assert.ok(["standard","alternate"].includes(variant));
  const prompts=variant==="alternate"?alternate:standard;
  const ranges=variant==="alternate"?[[6,66],[0,54]]:[[12,60],[0,60]];
  const root = await mkdtemp(join(tmpdir(),"kavio-planner-"));
  const path = file=>join(root,file);
  const hash = async file=>createHash("sha256").update(await readFile(path(file))).digest("hex");
  const ledger = {version:2,variant,mode:"fixed-tool-prediction",model:model.metadata,system,platform:process.platform,
    cpu:cpus()[0].model,node:process.version,cache:"fresh render directory",cost:null,interventions:0,setup:[],results:[]};
  const {tools} = createCatalog({editRoot:root});
  async function call(log,name,input) {
    log.push(name);
    const result = await tools.find(tool=>tool.name===name).handler(input);
    assert.ok(result.ok,JSON.stringify(result.errors));
    return result.data;
  }
  try {
    recording(path("input.mp4"),0,3,{audioClock:true});
    const source = await hash("input.mp4");
    const ready = await call(ledger.setup,"doctor_edit",{});
    assert.ok(ready.workflows["render-video"].ready);
    let project = "original.json";
    const ingested=await call(ledger.setup,"ingest_edit",{project,recordings:["input.mp4"],noSpeech:true,fps:24});
    const identity=await call(ledger.setup,"identify_edit",{project,baseRevision:ingested.revision});
    assert.equal(identity.revision,ingested.revision);
    assert.equal(identity.assets[0].sha256,source);
    const expectedSourceDigest=identity.sourceDigest;
    assert.match(expectedSourceDigest,/^[a-f0-9]{64}$/);
    const original = await hash(project);
    const preserved = new Map([["input.mp4",source],[project,original]]);
    let previous;
    for (const [i,prompt] of prompts.entries()) {
      const row = {prompt,status:"failed",tools:[],retries:0};
      ledger.results.push(row);
      if (i && ledger.results[0].status!=="passed") { row.status="blocked-by-first-turn"; continue; }
      const start = performance.now();
      let stage = "inspect";
      try {
        const {revision,...inspection} = await call(row.tools,"inspect_edit",{project});
        const planner = createEditPlanner({editRoot:root,project,baseRevision:revision,sceneIds:inspection.scenes.map(s=>s.id)});
        const messages = [{role:"system",content:system},{role:"user",content:JSON.stringify({previous,inspection,prompt})}];
        row.attempts=[];
        let plan, operations;
        for (let attempt=0;attempt<2;attempt++) {
          const trial={};
          row.attempts.push(trial);
          row.retries=attempt;
          stage="predict";
          const {calls,...usage} = await model.predict(messages,toOpenAITools([planner]));
          Object.assign(trial,usage,{toolCalls:calls.length});
          stage="tool-schema";
          assert.equal(calls.length,1);
          const prediction = calls[0].function;
          assert.equal(prediction.name,planner.name);
          row.tools.push(planner.name);
          if (Array.isArray(prediction.arguments?.operations)) {
            trial.operations = prediction.arguments.operations.slice(0,100).map(op=>{
              const name=planner.inputSchema.properties.operations.items.properties.op.enum.includes(op?.op)?op.op:"unknown";
              return {op:name,...Object.fromEntries(["start","end","deltaFrames","atFrame","durationFrames","inFrame"]
                .filter(key=>Number.isFinite(op?.[key])).map(key=>[key,op[key]]))};
            });
          }
          plan = await planner.handler(prediction.arguments);
          if (!plan.ok) {
            trial.code=plan.errors[0].code;
            if (!attempt && trial.code==="INVALID_EDIT") {
              // Return the same validation message a real host receives, never the oracle.
              messages.push({role:"user",content:JSON.stringify({rejected:prediction.arguments,
                validation:plan.errors[0].message,request:"Correct this plan and return one tool call."})});
              continue;
            }
            throw Error("Rejected plan");
          }
          operations=prediction.arguments.operations;
          break;
        }
        stage="timing";
        const [first,length]=ranges[i];
        row.plannedFrames=plan.data.frames;
        assert.equal(plan.data.frames,length);
        const next="cut-"+(i+1)+".json";
        const written = await call(row.tools,"apply_edit",{project,baseRevision:revision,operations,filename:next});
        assert.equal(written.revision,plan.data.revision);
        const output = {project:next,baseRevision:written.revision,filename:"cut-"+(i+1)+".mp4"};
        stage="render";
        const rendered=await call(row.tools,"render_edit",{...output,expectedSourceDigest});
        assert.equal(rendered.sourceDigest,expectedSourceDigest);
        assert.equal(rendered.revision,written.revision);
        output.expectedSha256=rendered.sha256;
        assert.match(output.expectedSha256,/^[a-f0-9]{64}$/);
        stage="decode";
        row.frames=verify(path(output.filename),[[0,first,length]],false,{audioClock:true});
        assert.equal((await call(row.tools,"audit_edit_export",output)).passed,true);
        const board = await call(row.tools,"storyboard_edit",{...output,folder:"board-"+i,frames:[0,length-1]});
        assert.deepEqual(board.samples.map(sample=>sample.frame),[0,length-1]);
        row.sourceFrames=[first,first+length-1];
        row.revision=written.revision;
        preserved.set(next,await hash(next));
        preserved.set(output.filename,await hash(output.filename));
        previous={prompt,inspection};
        project=next;
        row.status="passed";
      } catch {
        row.stage=stage;
      } finally {
        row.elapsedMs=Math.round(performance.now()-start);
        for (const [file,digest] of preserved) assert.equal(await hash(file),digest,"Prior artifact changed");
      }
    }
    return ledger;
  } finally { await rm(root,{recursive:true,force:true}); }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const report=await evaluatePlanner(await localModel(process.argv[2],!process.argv.includes("--no-think")),
    process.argv.includes("--alternate")?"alternate":"standard");
  console.log(JSON.stringify(report,null,2));
  if (report.results.some(row=>row.status!=="passed")) process.exitCode=1;
}
