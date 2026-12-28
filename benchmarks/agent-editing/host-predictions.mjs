// Fixed classification and timing tasks. The model sees only the public catalog,
// synthetic ranges and diagnostics. It has no access to the hosts or filesystem.
import { readFile } from "node:fs/promises";
import { createCatalog } from "../../packages/mcp/dist/index.js";
import { localModel } from "./local-planner.mjs";

const object=properties=>({type:"object",properties,required:Object.keys(properties),additionalProperties:false});
const choice=values=>({type:"string",enum:values});
const first="Check readiness before creating a no-speech project from one three-second recording at 24 fps. Remove the first half second and keep the rest.";
const follow="Use the saved project from the preceding turn. Undo the opening trim and remove only the final half second from the original recording.";
const evidence="Read the current scene and revision, preview the diff without writing, save a new sibling, export its MP4, verify its streams and decode the first and last frames as a storyboard. Use each necessary tool once.";
export const briefs=[first+" "+evidence,follow+" "+evidence];

export function validateWorkflow(value,names,turn) {
  const steps=value?.steps;
  // ingest_edit already returns the full inspected scene list and revision.
  // On subsequent turns a saved sibling must be inspected independently.
  const prefix=turn ? ["inspect_edit"] : ["doctor_edit","ingest_edit"];
  if (turn && steps?.[0]==="doctor_edit") prefix.unshift("doctor_edit");
  if (!turn && steps?.[2]==="inspect_edit") prefix.push("inspect_edit");
  prefix.push("plan_edit","apply_edit");
  if (steps?.[prefix.length]==="inspect_edit") prefix.push("inspect_edit");
  prefix.push("render_edit");
  if (!Array.isArray(steps) || steps.length!==prefix.length+2 ||
      !steps.every(name=>names.includes(name)) || !prefix.every((name,i)=>steps[i]===name) ||
      !["storyboard_edit","audit_edit_export"].every(name=>steps.slice(-2).includes(name)))
    throw Error("workflow");
  const {op,start,end}=value;
  if (!["trim_scene","set_scene_range"].includes(op) || !Number.isFinite(start) || !Number.isFinite(end) ||
      !(start>=0 && start<end && end<=3)) throw Error("operation");
  return {steps,op,start,end};
}

export function validateDiagnosis(value,blockers) {
  if (!blockers.includes("ffmpeg") || !Array.isArray(value?.missing) ||
      !blockers.every(id=>value.missing.includes(id)) || value.missing.some(id=>!blockers.includes(id)) ||
      value.missing.length!==blockers.length || value.action!=="check_path" || value.exportReady!==false)
    throw Error("diagnosis");
}

export async function predictions(name,root,names) {
  const model=await localModel(name,true);
  const {tools}=createCatalog({editRoot:root});
  const catalog=tools.filter(tool=>names.includes(tool.name)).map(({name,description})=>({name,description}));
  if (catalog.length!==names.length) throw Error("Host and benchmark catalogs differ");
  const operations=tools.find(t=>t.name==="plan_edit").inputSchema.properties.operations;
  const skill=await readFile(new URL("../../packages/mcp/plugins/kavio-ai/skills/kavio-ai/SKILL.md",import.meta.url),"utf8");
  const guide=skill.match(/With an authorized MCP edit root,[\s\S]*?fresh sibling filenames for outputs\./)?.[0];
  if (!guide) throw Error("Review the current skill before benchmarking");
  const rows=[];
  const report={model:model.metadata,rows};
  async function predict(task,input,format,check) {
    const row={task,status:"failed"};
    rows.push(row);
    const start=performance.now();
    try {
      const result=await model.predictJson([{role:"user",content:JSON.stringify(input)}],format);
      row.inputTokens=result.inputTokens;
      row.outputTokens=result.outputTokens;
      const value=JSON.parse(result.content);
      if (task==="limited-path") {
        const ids=input.checks.map(c=>c.id);
        if (Array.isArray(value?.missing)) row.missing=value.missing.filter(id=>ids.includes(id));
        if (typeof value?.exportReady==="boolean") row.exportReady=value.exportReady;
        if (format.properties.action.enum.includes(value?.action)) row.action=value.action;
      }
      if (Array.isArray(value?.steps)) row.steps=value.steps.slice(0,12).map(s=>names.includes(s)?s:"unknown");
      if (operations.items.properties.op.enum.includes(value?.op)) row.op=value.op;
      for (const k of ["start","end"]) if (Number.isFinite(value?.[k])) row[k]=value[k];
      const checked=check(value);
      row.status="accepted";
      return checked;
    } catch (error) {
      row.reason=["workflow","operation","diagnosis"].includes(error.message)?error.message:"inference-or-format";
      throw Error("Prediction failed");
    } finally { row.elapsedMs=Math.round(performance.now()-start); }
  }
  return {report,
    async diagnose(data) {
      const {blockers}=data.workflows["render-video"];
      const checks=data.checks.map(({id,available,hint})=>({id,available,hint}));
      await predict("limited-path",{request:"Return missing as the exact list of blocker IDs in workflows.render-video, exportReady as its ready boolean and action as one of export, check_path, install or change_project. Base recovery on the hints. Do not install software.",
        workflows:data.workflows,checks},object({missing:{type:"array",items:choice(checks.map(c=>c.id)),maxItems:checks.length},
        action:choice(["export","check_path","install","change_project"]),exportReady:{type:"boolean"}}),
        value=>validateDiagnosis(value,blockers));
    },
    select(turn,prior) {
      return predict(turn?"revision":"initial",{request:briefs[turn],originalSeconds:3,previous:prior ? {request:first,retainedSourceSeconds:prior} : undefined,
        instruction:"List the ordered tool names. Choose a single operation for the only scene. Give the retained half-open interval in absolute source seconds.",
        state:turn?"Only the just-saved project exists. Ready to revise.":"No project exists yet. The available recording contains no speech.",
        guide,catalog,operationGuide:operations.description},object({steps:{type:"array",items:choice(names),maxItems:12},
        op:choice(operations.items.properties.op.enum),start:{type:"number"},end:{type:"number"}}),
        value=>validateWorkflow(value,names,turn));
    }};
}
