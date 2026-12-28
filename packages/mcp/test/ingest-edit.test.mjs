import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ingestEdit, inspectEdit } from "@kitsra/kavio-render/editor";
import { createCatalog, toOpenAITools, toAnthropicTools, toGeminiTools } from "../dist/index.js";
import { fixtures, verify } from "../../../benchmarks/agent-editing/cuts.mjs";

const cli = fileURLToPath(new URL("../../../bin/kavio.js", import.meta.url));
const server = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const e2e = {skip:process.env.KAVIO_EDITOR_E2E !== "1"};
const load = async path=>JSON.parse(await readFile(path,"utf8"));
async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(),"kavio-ingest-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,"cut"));
  return root;
}

test("all provider adapters describe the same offline ingest arguments",()=>{
  const {tools} = createCatalog();
  for (const name of ["identify_edit","analyze_edit","read_analysis","search_transcript","select_excerpts"]) {
    const schema = toOpenAITools(tools).find(t=>t.function.name===name).function.parameters;
    assert.deepEqual(toAnthropicTools(tools).find(t=>t.name===name).input_schema,schema);
    assert.deepEqual(toGeminiTools(tools)[0].functionDeclarations.find(t=>t.name===name).parameters.properties,schema.properties);
    assert.ok(schema.required.includes("baseRevision"));
  }
  const openai = toOpenAITools(tools).find(t=>t.function.name==="ingest_edit").function.parameters;
  const anthropic = toAnthropicTools(tools).find(t=>t.name==="ingest_edit").input_schema;
  const gemini = toGeminiTools(tools)[0].functionDeclarations.find(t=>t.name==="ingest_edit").parameters;
  assert.deepEqual(openai.required,["project","recordings"]);
  assert.deepEqual(openai,anthropic);
  assert.deepEqual(gemini.properties,openai.properties);
  assert.equal(openai.additionalProperties,false);
});

test("ingest denies ambiguous modes, traversal, symlinks, oversized files and unexpected fields",async t=>{
  const root = await workspace(t);
  const tool = editRoot=>createCatalog({editRoot}).tools.find(t=>t.name==="ingest_edit").handler;
  const request = {project:"cut/new.json",recordings:["clip.mp4"],noSpeech:true};
  assert.equal((await tool("")(request)).errors[0].code,"EDIT_ROOT_REQUIRED");
  await writeFile(join(root,"clip.mp4"),"invalid");
  await writeFile(join(root,"words.json"),"[]");
  await symlink(join(root,"clip.mp4"),join(root,"alias.mp4"));
  await symlink(join(root,"cut"),join(root,"alias"));
  await symlink(join(root,"words.json"),join(root,"alias.json"));
  await writeFile(join(root,"large.mp4"),"");
  await truncate(join(root,"large.mp4"),512*1024*1024+1);
  await writeFile(join(root,"large.json"),"");
  await truncate(join(root,"large.json"),8*1024*1024+1);
  for (const patch of [
    {recordings:[]},{recordings:Array(65).fill("clip.mp4")},{recordings:["large.mp4"]},
    {recordings:["../clip.mp4"]},{recordings:["alias.mp4"]},{recordings:[join(root,"clip.mp4")]},
    {project:"../new.json"},{project:"alias/new.json"},{project:".kavio-history-test/new.json"},
    {transcripts:["words.json"]},{noSpeech:false},{noSpeech:undefined},{fps:0},{captions:"no"},
    {noSpeech:undefined,transcripts:["alias.json"]},{noSpeech:undefined,transcripts:["large.json"]},
    {noSpeech:undefined,transcripts:["../words.json"]},{noSpeech:undefined,transcripts:[]},
    {python:"untrusted"},{transcribe:"untrusted"},
  ]) {
    const response = await tool(root)({...request,...patch});
    assert.equal(response.errors?.[0]?.code,"INVALID_EDIT",JSON.stringify(patch));
    assert.ok(!JSON.stringify(response).includes(root));
  }
  assert.deepEqual(await readdir(join(root,"cut")),[]);
});

test("CLI, SDK and MCP ingest the same project and complete a two-turn stdio revision",e2e,async t=>{
  const root = await workspace(t);
  const checks = {audioClock:true};
  fixtures(root,checks);
  const client = new Client({name:"local-qualification",version:"1"});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[server],
    env:{PATH:process.env.PATH,KAVIO_EDIT_ROOT:root,KAVIO_WHISPER_PYTHON:"/missing",KAVIO_WHISPER_MODEL:"/missing"}}));
  t.after(()=>client.close());
  assert.ok((await client.listTools()).tools.some(tool=>tool.name==="ingest_edit"));
  async function call(name,args,error=false) {
    const result = await client.callTool({name,arguments:args});
    assert.equal(result.isError ?? false,error,result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const doctor = await call("doctor_edit",{});
  assert.equal(doctor.workflows.edit.ready,true);
  assert.equal(doctor.workflows["render-video"].ready,true);
  assert.ok(!JSON.stringify(doctor).includes(root));
  const recordings = ["0.mp4","1.mp4"];
  const transcripts = recordings.map((_,i)=>[{word:"private-"+i,start:0.25,end:0.75}]);
  const files = ["a.json","b.json"];
  for (const [i,file] of files.entries()) await writeFile(join(root,file),JSON.stringify(transcripts[i]));
  const project = "cut/new.json";
  const request = {project,recordings,transcripts:files,fps:24,captions:false};
  const info = await call("ingest_edit",request);
  assert.doesNotMatch(JSON.stringify(info),/private|\.mp4/);
  const original = await load(join(root,project));
  const sdk = await ingestEdit(recordings.map(file=>join(root,file)),{projectDir:join(root,"cut"),fps:24,captions:false,transcripts});
  assert.deepEqual(info,inspectEdit(sdk));
  assert.deepEqual(original,sdk);
  execFileSync(process.execPath,[cli,"--json","edit",...recordings,"--out","cli","--fps","24",
    "--no-captions","--words",files[0],"--words",files[1]],{cwd:root});
  assert.deepEqual(await load(join(root,"cli/edit.json")),original);
  assert.equal(original.words[1].start,2.25);
  await call("ingest_edit",request,true);
  const silent = await call("ingest_edit",{project:"cut/silent.json",recordings:["0.mp4"],noSpeech:true,fps:24});
  assert.equal(silent.wordCount,0);
  assert.equal((await load(join(root,"cut/silent.json"))).version,1);

  const prompt = await client.getPrompt({name:"revise_recording",arguments:{project,brief:"Trim half a second from the first shot."}});
  assert.ok(prompt.messages[0].content.text.includes("plan_edit"));
  const first = {project,baseRevision:info.revision,operations:[
    {op:"trim_scene",id:info.scenes[0].id,start:0.5,end:2},
  ]};
  const plan = await call("plan_edit",first);
  const saved = await call("apply_edit",{...first,filename:"one.json"});
  assert.equal(saved.revision,plan.revision);
  await call("render_edit",{project:"cut/one.json",baseRevision:saved.revision,filename:"one.mp4"});
  assert.equal(verify(join(root,"cut/one.mp4"),[[0,12,36],[1,0,48]],false,checks),84);
  const second = {project:"cut/one.json",baseRevision:info.revision,operations:[
    {op:"move_scene",id:info.scenes[1].id,toIndex:0},
  ]};
  assert.equal((await call("apply_edit",{...second,filename:"two.json"},true))[0].code,"STALE_REVISION");
  second.baseRevision = (await call("inspect_edit",{project:second.project})).revision;
  const revised = await call("apply_edit",{...second,filename:"two.json"});
  const final = {project:"cut/two.json",baseRevision:revised.revision};
  const layout = await call("audit_edit",{...final,frames:[0,47,48,83]});
  assert.equal(layout.passed,true);
  assert.deepEqual(layout.issues,[]);
  assert.deepEqual(layout.sampledFrames,[]); // No caption or text layers to measure.
  const output = {...final,filename:"two.mp4"};
  await call("render_edit",output);
  assert.equal((await call("audit_edit_export",output)).passed,true);
  const board = await call("storyboard_edit",{...output,folder:"review"});
  const sampled = board.samples.map(sample=>sample.frame);
  for (const frame of [0,47,48,83]) assert.ok(sampled.includes(frame),"Missing review frame "+frame);
  assert.equal(verify(join(root,"cut/two.mp4"),[[1,0,48],[0,12,36]],false,checks),84);
  assert.deepEqual(await load(join(root,project)),original);
});

test("failed ingest leaves no artifacts and racing creators cannot replace one another",e2e,async t=>{
  const root = await workspace(t);
  fixtures(root);
  const tool = createCatalog({editRoot:root}).tools.find(t=>t.name==="ingest_edit").handler;
  const request = {project:"cut/start.json",recordings:["0.mp4"],fps:24};
  await writeFile(join(root,"bad.json"),JSON.stringify([{word:"private",start:-1,end:0.25}]));
  await writeFile(join(root,"playlist.mp4"),"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n0.mp4\n#EXT-X-ENDLIST\n");
  for (const patch of [{transcripts:["bad.json"]},{recordings:["playlist.mp4"],noSpeech:true}]) {
    const result = await tool({...request,...patch});
    assert.equal(result.ok,false);
    assert.ok(!JSON.stringify(result).includes("private"));
    assert.deepEqual(await readdir(join(root,"cut")),[]);
  }
  const published = await Promise.all(["0.mp4","1.mp4"].map(file=>tool({...request,recordings:[file],noSpeech:true})));
  assert.equal(published.filter(r=>r.ok).length,1);
  assert.equal(published.find(r=>!r.ok).errors[0].message,"Output already exists.");
  assert.deepEqual(await readdir(join(root,"cut")),["start.json"]);
  assert.deepEqual(inspectEdit(await load(join(root,request.project))),published.find(r=>r.ok).data);
});

test("SDK requires one speech mode, validates removal indexes and preserves CLI timing",e2e,async t=>{
  const root = await workspace(t);
  fixtures(root);
  const paths = [join(root,"0.mp4")];
  const options = {projectDir:join(root,"cut")};
  for (const patch of [{},{noSpeech:true,transcripts:[[]]},{transcripts:[]},{noSpeech:true,removeWords:[0]}])
    await assert.rejects(ingestEdit(paths,{...options,...patch}));
  const words = [{start:0.5,end:1,word:"cut"}];
  const project = await ingestEdit(paths,{...options,removeWords:[0],transcribe:async(path,offset)=>{
    assert.equal(path,paths[0]);
    assert.ok(Number.isFinite(offset));
    return words;
  }});
  await writeFile(join(root,"a.json"),JSON.stringify(words));
  execFileSync(process.execPath,[cli,"--json","edit","0.mp4","--out","cli","--words","a.json","--remove","0"],{cwd:root});
  assert.deepEqual(project,await load(join(root,"cli/edit.json")));
  assert.deepEqual(project.scenes.map(s=>[s.start,s.end]),[[0,0.5],[1,2]]);
});

test("MCP identifies words, pages cuts and speaker turns, rejects stale media and reports",e2e,async t=>{
  const root = await workspace(t);
  const dir = join(root,"cut");
  const source = join(root,"take.mp4");
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","color=black:s=320x180:r=24:d=1",
    "-f","lavfi","-i","color=white:s=320x180:r=24:d=1","-f","lavfi","-i","sine=f=600:d=2",
    "-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0[v]","-map","[v]","-map","2:a",
    "-c:v","libx264","-c:a","aac",source]);
  const {tools} = createCatalog({editRoot:root});
  const project = "cut/start.json";
  async function call(name,args,error) {
    const result = await tools.find(tool=>tool.name===name).handler({project,...args});
    if (error) {
      assert.equal(result.errors?.[0]?.code,error,JSON.stringify(result));
      assert.ok(!JSON.stringify(result).includes(root));
    } else assert.ok(result.ok,JSON.stringify(result.errors));
    return result.data;
  }
  await writeFile(join(root,"words.json"),JSON.stringify([
    {word:"private",start:0.1,end:0.4},{word:"phrase",start:0.4,end:0.8},
    {word:"private",start:1.2,end:1.6},
  ]));
  const {revision:baseRevision} = await call("ingest_edit",{recordings:["take.mp4"],transcripts:["words.json"],fps:24});
  const identity = await call("identify_edit",{baseRevision,limit:1});
  assert.equal(identity.nextOffset,1);
  assert.match(identity.words[0].id,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(identity),/private|take.mp4/);
  const analysis = "shots.json";
  await writeFile(join(dir,"speakers.rttm"),[
    "SPEAKER file 1 0.000 0.600 <NA> <NA> host <NA> <NA>",
    "SPEAKER file 1 0.550 0.500 <NA> <NA> guest <NA> <NA>",
  ].join("\n"));
  const request = {baseRevision,filename:analysis,rttm:["speakers.rttm"]};
  const summary = await call("analyze_edit",request);
  assert.deepEqual(summary.recordings,[{sourceIndex:0,cutCount:1,turnCount:2}]);
  assert.doesNotMatch(JSON.stringify(summary),/host|guest|private/);
  const page = {baseRevision,analysis,sourceIndex:0,kind:"turns",limit:1};
  assert.equal((await call("read_analysis",page)).nextOffset,1);
  assert.equal((await call("read_analysis",{...page,offset:1})).items[0].speaker,"guest");
  assert.equal((await call("read_analysis",{...page,kind:"cuts"})).items[0].time,1);
  const query = {baseRevision,analysis,query:"private phrase",speaker:"guest"};
  assert.deepEqual((await call("search_transcript",query)).matches[0].speakers,["host","guest"]);
  assert.deepEqual((await call("search_transcript",{...query,query:"private"})).matches,[]);
  await call("analyze_edit",request,"EDIT_FAILED");
  await call("analyze_edit",{...request,channels:["channel"]},"INVALID_EDIT");
  await call("analyze_edit",{...request,rttm:["../escape.rttm"]},"INVALID_EDIT");
  await call("read_analysis",{...page,sourceIndex:1},"INVALID_EDIT");
  await call("identify_edit",{baseRevision,offset:4},"INVALID_EDIT");
  await call("search_transcript",{...query,analysis:"../escape.json"},"INVALID_EDIT");
  const mics = await call("analyze_edit",{baseRevision,channels:["isolated"],filename:"mic.json"});
  assert.equal(mics.recordings[0].turnCount,1);
  assert.ok(!(await readdir(dir)).some(name=>name.startsWith(".kavio-")));
  const changed = await call("apply_edit",{baseRevision,filename:"changed.json",operations:[{op:"set_captions",enabled:false}]});
  await call("search_transcript",{...query,project:"cut/changed.json",baseRevision:changed.revision},"STALE_REVISION");
  await writeFile(source,"replaced");
  await call("read_analysis",page,"STALE_REVISION");
  await call("search_transcript",query,"STALE_REVISION");
  assert.equal((await call("search_transcript",{baseRevision,query:"private"})).matches.length,2);
});

test("MCP doctor reports missing tools before ingest and never echoes private paths",async t=>{
  const root = await workspace(t);
  const client = new Client({name:"missing-tools",version:"1"});
  const missing = join(root,"sensitive-binary-location");
  await client.connect(new StdioClientTransport({command:process.execPath,args:[server],
    env:{PATH:"",KAVIO_EDIT_ROOT:root,KAVIO_CHROMIUM_PATH:missing,KAVIO_FFMPEG_PATH:missing}}));
  t.after(()=>client.close());
  const result = await client.callTool({name:"doctor_edit",arguments:{}});
  assert.equal(result.isError ?? false,false);
  const report = JSON.parse(result.content[0].text);
  assert.deepEqual(report.workflows.edit.blockers,["ffmpeg","ffprobe"]);
  assert.deepEqual(report.workflows.render.blockers,["ffmpeg","ffprobe","renderer","chromium"]);
  assert.ok(report.checks.filter(row=>!row.available).every(row=>row.code && row.hint));
  assert.ok(!result.content[0].text.includes(root));
  assert.deepEqual(await readdir(root),["cut"]);
  const doctor = createCatalog({editRoot:root}).tools.find(tool=>tool.name==="doctor_edit");
  assert.equal((await doctor.handler({executablePath:missing})).ok,false);
});

test("bound transcripts survive relocation and refuse swapped recordings before publication",e2e,async t=>{
  const root=await workspace(t);
  fixtures(root);
  const {transcribeRecording}=await import("@kitsra/kavio-render/editor");
  const source=join(root,"0.mp4");
  let calls=0;
  const bound=await transcribeRecording(source,async(path,offset)=>{
    assert.equal(path,source);
    assert.ok(Number.isFinite(offset));
    calls++;
    return [{word:"confidential",start:0.1,end:0.5}];
  });
  const dir=join(root,"cut");
  const options={projectDir:dir,transcripts:[bound]};
  await writeFile(join(root,"copy.mp4"),await readFile(source));
  const copy=await ingestEdit([join(root,"copy.mp4")],options);
  assert.deepEqual(copy.words,bound.words);
  assert.equal(calls,1);
  await assert.rejects(ingestEdit([join(root,"1.mp4")],options),{code:"TRANSCRIPT_MISMATCH"});
  for(const patch of [{format:"kavio-transcript-v2"},{sourceSha256:""},{words:null}])
    await assert.rejects(ingestEdit([source],{...options,transcripts:[{...bound,...patch}]}),{code:"INVALID_EDIT"});
  const tool=createCatalog({editRoot:root}).tools.find(t=>t.name==="ingest_edit").handler;
  await writeFile(join(root,"bound.json"),JSON.stringify(bound));
  await writeFile(join(root,"plain.json"),"[]");
  const request={recordings:["1.mp4","0.mp4"],project:"cut/reuse.json",transcripts:["bound.json","plain.json"]};
  const failed=await tool(request);
  assert.equal(failed.errors[0].code,"TRANSCRIPT_MISMATCH");
  assert.doesNotMatch(JSON.stringify(failed),/confidential|\.mp4|[0-9a-f]{64}/);
  assert.deepEqual(await readdir(dir),[]);
  const accepted=await tool({...request,transcripts:["plain.json","bound.json"]});
  assert.equal(accepted.data.wordCount,1);
  assert.equal((await load(join(root,request.project))).words[0].start,2.1);
  await assert.rejects(transcribeRecording(source,async()=>{
    await writeFile(source,await readFile(join(root,"1.mp4")));
    return bound.words;
  }),{code:"TRANSCRIPT_MISMATCH"});
});

test("bound transcription handles audio-only inputs and bypasses providers for silent video",e2e,async t=>{
  const root=await workspace(t);
  const {transcribeRecording}=await import("@kitsra/kavio-render/editor");
  const audio=join(root,"take.wav"),silent=join(root,"silent.mp4");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","sine=frequency=600:d=1",audio]);
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=red:s=64x64:d=1",silent]);
  const result=await transcribeRecording(audio,async(_,offset)=>{
    assert.equal(offset,0);
    return [{word:"demo",start:0,end:0.5}];
  });
  assert.equal(result.words.length,1);
  const empty=await transcribeRecording(silent,async()=>assert.fail("Unexpected speech worker"));
  assert.deepEqual(empty.words,[]);
});
