import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtemp,readdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {excerptRequests,inspectEdit} from "@kitsra/kavio-render/editor";

test("edit-excerpts agrees with SDK and rejects untrusted input without echoing phrases",async t=>{
  const cwd=await mkdtemp(join(tmpdir(),"kavio-quotes-"));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const project={version:1,width:320,height:180,duration:5,fps:24,audio:true,source:"unopened.mp4",
    scenes:[{id:"s",start:0,end:5}],words:[{word:"Private.",start:1,end:2}]};
  const rev=inspectEdit(project).revision;
  await writeFile(join(cwd,"cut.json"),JSON.stringify(project));
  function run(input,code=0,extra=[]) {
    const {stdout,stderr,status}=spawnSync(process.execPath,[fileURLToPath(new URL("../../../bin/kavio.js",import.meta.url)),
      "--json","edit-excerpts","cut.json","--revision",rev,"--request-stdin",...extra],{cwd,input,encoding:"utf8"});
    assert.equal(status,code);
    assert.equal(stderr,"");
    const {ok,command,...result}=JSON.parse(stdout);
    assert.equal(command,"edit-excerpts");
    assert.equal(ok,code===0);
    if (code) assert.doesNotMatch(stdout,/PRIVATE_MARKER/);
    return result;
  }
  const input={queries:["private"]};
  const list=run(JSON.stringify(input));
  assert.deepEqual(list,excerptRequests(project,rev,input));
  const select={...input,shortlistId:list.shortlistId,ids:[1]};
  assert.deepEqual(run(JSON.stringify(select)),excerptRequests(project,rev,select));
  for (const bad of ['{"PRIVATE_MARKER":',Buffer.from([255]),"x".repeat(65537),
      '{"queries":["PRIVATE_MARKER"],"filename":"outside.json"}','{"queries":[""]}'])
    assert.equal(run(bad,1).errors[0].code,"INVALID_EDIT");
  run(JSON.stringify(input),1,["--out","leak.json"]);
  assert.deepEqual(await readdir(cwd),["cut.json"]);
});

test("speaker analysis is explicitly authorized by file, with matching SDK choices and fail-closed media checks",async t=>{
  const {createHash}=await import("node:crypto");
  const cwd=await mkdtemp(join(tmpdir(),"kavio-speaker-"));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const project={version:1,width:320,height:180,duration:5,fps:24,audio:true,source:"take.mp4",
    scenes:[{id:"s",start:0,end:5}],words:[{word:"Topic.",start:1,end:2},{word:"Topic.",start:3,end:4}]};
  const rev=inspectEdit(project).revision;
  const speaker="PRIVATE_MARKER";
  const request={queries:["topic"],sourceIndex:0,speaker};
  const analysis={version:1,revision:rev,recordings:[{sourceIndex:0,duration:5,
    sha256:createHash("sha256").update("source").digest("hex"),
    speakers:{id:"review",version:"1",turns:[{speaker,start:2.5,end:4.5}]}}]};
  await writeFile(join(cwd,"cut.json"),JSON.stringify(project));
  await writeFile(join(cwd,"take.mp4"),"source");
  await writeFile(join(cwd,"report.json"),JSON.stringify(analysis));
  function run(payload,expected=0,args=["--analysis","report.json"]) {
    const {stdout,stderr,status}=spawnSync(process.execPath,[fileURLToPath(new URL("../../../bin/kavio.js",import.meta.url)),
      "--json","edit-excerpts","cut.json","--revision",rev,"--request-stdin",...args],
      {cwd,input:JSON.stringify(payload),encoding:"utf8"});
    assert.equal(status,expected,stdout);
    assert.equal(stderr,"");
    assert.doesNotMatch(stdout,/PRIVATE_MARKER/);
    const {ok,command,...result}=JSON.parse(stdout);
    return result;
  }
  const menu=run(request);
  assert.deepEqual(menu,excerptRequests(project,rev,{...request,analysis}));
  const selected={...request,shortlistId:menu.shortlistId,ids:[1]};
  assert.equal(run(selected).excerpts[0].first,1);
  assert.equal(run({...request,analysis},1,[]).errors[0].code,"INVALID_EDIT");
  assert.equal(run(request,1,[]).errors[0].code,"INVALID_EDIT");
  await writeFile(join(cwd,"take.mp4"),"replaced");
  assert.equal(run(selected,1).errors[0].code,"STALE_REVISION");
});
