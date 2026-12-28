// Exercise installed host transports with private, disposable configuration.
// Optional local predictions use an existing Ollama model and synthetic inputs only.
import { claudeTransport } from "./editor-claude-transport.mjs";
import { hostLoop } from "./editor-host-loop.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { cpus,tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { once } from "node:events";

const modelArgs=process.argv.slice(2).filter(arg=>/^--local-(model|agent)=/.test(arg));
if (modelArgs.length>1) throw Error("Select one inference mode");
const [modelArg]=modelArgs;
const agent=modelArg?.startsWith("--local-agent=");
const modelName=modelArg?.split("=")[1];
const benchmark = process.argv.includes("--benchmark");
if (modelArg && (!modelName || benchmark)) throw Error("Run either --local-model=NAME or --local-agent=NAME separately from --benchmark");
const predictionModule=modelName ? await import(agent?"../benchmarks/agent-editing/live-actions.mjs":"../benchmarks/agent-editing/host-predictions.mjs") : null;
const chromium=benchmark ? process.env.KAVIO_CHROMIUM_PATH ??
  createRequire(new URL("../packages/render/package.json",import.meta.url))("playwright").chromium.executablePath() : undefined;
const root = await mkdtemp(join(tmpdir(),"kavio-host-mcp-"));
const server = process.argv.slice(2).find(arg=>arg!=="--benchmark" && arg!==modelArg) ?? fileURLToPath(new URL("../packages/mcp/dist/bin.js",import.meta.url));
const env = { PATH:process.env.PATH, HOME:root, CODEX_HOME:join(root,"codex"),
  CLAUDE_CONFIG_DIR:join(root,"claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1",
  DISABLE_AUTOUPDATER:"1", NO_COLOR:"1", LANG:"en_US.UTF-8" };
const name = "kavio-qualification";
const options = {cwd:root,env};
const run = (binary,...args)=>execFileSync(binary,args,{...options,timeout:30000,encoding:"utf8",stdio:"pipe"}).trim();
const required = ["doctor_edit","ingest_edit","inspect_edit","plan_edit","apply_edit","render_edit",
  "analyze_edit","identify_edit","read_analysis","search_transcript","select_excerpts","storyboard_edit","audit_edit_export","convert_subtitles","convert_otio","create_video_proxy"];

const exercise=async (media,invoke,names)=>{
  if (agent) return predictionModule.liveActions(modelName,media,invoke,names);
  if (modelName) {
    const policy=await predictionModule.predictions(modelName,media,names);
    const attempted=[];
    async function record(tool,args,limited,turn) {
      const row={tool,turn,limited:Boolean(limited)};
      attempted.push(row);
      const response=await invoke(tool,args,limited,turn);
      row.error=Boolean(response.isError);
      return response;
    }
    try {
      return {...await hostLoop(media,record,policy),prediction:{...policy.report,status:"passed"}};
    } catch (error) {
      process.exitCode=1;
      const failure=error.message==="Prediction failed" ? "prediction" : "execution-or-verification";
      return {attempted,prediction:{...policy.report,status:"failed",failure}};
    }
  }
  const loop=await hostLoop(media,invoke);
  if (benchmark) {
    const {hostTasks}=await import("../benchmarks/agent-editing/host-tasks.mjs");
    loop.tasks=await hostTasks(media,invoke);
  }
  return loop;
};

async function codexCatalog(media) {
  const child = spawn("codex",["app-server","--listen","stdio://"],{...options,stdio:["pipe","pipe","ignore"]});
  const exit = once(child,"exit");
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send = message=>child.stdin.write(JSON.stringify(message)+"\n");
  const timer = setTimeout(()=>child.kill("SIGKILL"),modelName?480000:benchmark?300000:90000);
  async function request(id,method,params) {
    send({id,method,params});
    while (true) {
      const line = await lines.next();
      if (line.done) throw Error("Codex stopped before returning "+method);
      const message = JSON.parse(line.value);
      if (message.id !== id || message.method) continue;
      if (message.error) throw Error(method+" failed with code "+message.error.code);
      return message.result;
    }
  }
  try {
    await request(1,"initialize",{clientInfo:{name:"kavio_qualification",title:null,version:"1"},capabilities:{experimentalApi:true}});
    send({method:"initialized"});
    const {thread} = await request(2,"thread/start",{ephemeral:true,cwd:root,sandbox:"read-only",approvalPolicy:"never"});
    const threadId = thread.id;
    const result = await request(3,"mcpServerStatus/list",{serverName:name,threadId});
    const host = result.data.find(row=>row.name === name);
    assert.ok(host && !host.toolsError,"No Kavio catalog from Codex");
    for (const tool of required) assert.ok(host.tools[tool],"Missing Codex tool "+tool);
    let id=4;
    const loop=await exercise(media,(tool,args,limited)=>request(id++,"mcpServer/tool/call",{
      threadId,server:limited ? name+"-limited" : name,tool,arguments:args
    }),Object.keys(host.tools).sort());
    return {discovery:"passed",tools:Object.keys(host.tools).length,names:Object.keys(host.tools).sort(),loop};
  } finally {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
    clearTimeout(timer);
  }
}

try {
  const media = join(root,"media");
  for (const path of [env.CODEX_HOME,env.CLAUDE_CONFIG_DIR,media]) await mkdir(path);
  const cache=join(root,"codex-cache"), claudeCache=join(root,"claude-cache");
  if (benchmark) for (const dir of [cache,claudeCache]) await mkdir(dir,{mode:0o700});
  const registration = [name,"--env","KAVIO_EDIT_ROOT="+media,...(benchmark?["--env","KAVIO_EDIT_CACHE="+cache,"--env","KAVIO_CHROMIUM_PATH="+chromium]:[]),"--",process.execPath,server];
  run("codex","mcp","add",...registration);
  const empty = join(root,"empty");
  await mkdir(empty);
  run("codex","mcp","add",name+"-limited","--env","PATH="+empty,...registration.slice(1));
  const codex = await codexCatalog(media);
  run("claude","mcp","add",...registration);
  const health = run("claude","mcp","list");
  assert.ok(health.split("\n").some(line=>line.includes(name) && /\bConnected\b/i.test(line)),
    "Claude Code did not report a connected Kavio server");
  const claudeMedia=join(root,"claude-media");
  await mkdir(claudeMedia);
  const claude=await claudeTransport({options,media:claudeMedia,empty,server,required,exercise,chromium,briefs:predictionModule?.briefs,cache:benchmark?claudeCache:undefined});
  const {tasks:claudeTasks,prediction:claudePrediction,...claudeLoop}=claude.loop;
  const {tasks:codexTasks,prediction:codexPrediction,...codexLoop}=codex.loop;
  if (!modelName) assert.deepEqual(claudeLoop,codexLoop);
  else if (claudePrediction.status==="passed" && codexPrediction.status==="passed")
    assert.deepEqual(claudeLoop.edits,codexLoop.edits);
  if (benchmark && [...claudeTasks,...codexTasks].some(task=>task.status==="failed")) process.exitCode=1;
  assert.deepEqual(claude.names,codex.names);
  console.log(JSON.stringify({...(benchmark?{version:1,platform:process.platform,arch:process.arch,cpu:cpus()[0].model,
    node:process.version,ffmpeg:run("ffmpeg","-version").split("\n")[0],cache:"private per host, fresh source paths for task 10",
    engine:JSON.parse(await readFile(new URL("../packages/mcp/package.json",import.meta.url),"utf8")).version,
    model:null,tokens:null,cost:null,interventions:0}:{}),codex:{version:run("codex","--version"),...codex},
    claude:{version:run("claude","--version"),connection:"passed",...claude},inference:agent?"local action selection after each observation, no provider inference":modelName?"local fixed predictions, no provider inference":"none",dispatch:"Codex app-server RPC and Claude Code loopback fixture"}));
} finally { await rm(root,{recursive:true,force:true}); }
