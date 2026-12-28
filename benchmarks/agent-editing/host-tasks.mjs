// Fixed requests through the installed host. No provider, credentials or customer media.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tenFixture } from "./ten-fixture.mjs";

export async function hostTasks(cwd,invoke) {
  const file=name=>join(cwd,name);
  const load=name=>JSON.parse(readFileSync(file(name),"utf8"));
  const hash=name=>createHash("sha256").update(readFileSync(file(name))).digest("hex");
  const ff=(...args)=>execFileSync("ffmpeg",["-nostdin","-v","error","-xerror",...args],{cwd,timeout:30000});
  const {audio,peak,pixels,words}=tenFixture(ff,(name,data)=>writeFileSync(file(name),JSON.stringify(data),{flag:"wx"}));
  const sources=()=>["a.mp4","b.mp4","a.json","b.json"].map(hash);
  const original=sources(), results=[];
  let snapshot;
  const base="cut.json";
  async function task(prompt,check) {
    const row={id:String(results.length+1).padStart(2,"0"),prompt,calls:[],status:"passed",retries:0};
    results.push(row);
    const start=performance.now();
    try {
      await check(row);
      assert.deepEqual(sources(),original);
      assert.equal(hash(base),snapshot);
    } catch (error) {
      row.status="failed";
      row.error=error.message.replaceAll(cwd,"<fixture>").slice(0,350);
    }
    row.elapsedMs=Math.round(performance.now()-start);
  }
  async function call(tool,args,expected="ok") {
    const entry={tool,code:"transport"};
    results.at(-1).calls.push(entry);
    const response=await invoke(tool,args);
    const data=JSON.parse(response.content[0].text);
    entry.code=response.isError?data[0].code:"ok";
    assert.equal(entry.code,expected,tool+" returned "+entry.code);
    return data;
  }
  const ingest=(project,recordings=["a.mp4","b.mp4"])=>call("ingest_edit",{project,recordings,transcripts:["a.json","b.json"],fps:30});
  const inspect=project=>call("inspect_edit",{project});
  const bound=async project=>({project,baseRevision:(await inspect(project)).revision});
  const apply=async (filename,operations,project=base,expected)=>call("apply_edit",{...await bound(project),filename,operations},expected);
  async function render(project,filename,segments=[60,60],blueFirst=false) {
    const report=await call("render_edit",{...await bound(project),filename});
    const bytes=ff("-i",filename,"-vf","scale=1:1","-fps_mode","passthrough","-pix_fmt","rgb24","-f","rawvideo","-");
    assert.equal(report.frames,segments[0]+segments[1]);
    assert.equal(bytes.length,report.frames*3);
    for (let i=0;i<report.frames;i++) assert.ok(bytes[i*3+((i<segments[0])===blueFirst?2:0)]>200,"Wrong source at "+i);
    (results.at(-1).outputs??=[]).push({filename,frames:report.frames,rendered:report.rendered,reused:report.reused});
    return report;
  }
  let first,second;
  const off=[{op:"set_captions",enabled:false}],correct=[{op:"correct_word",index:0,word:"Kai"}];
  await task("Ingest two recordings with supplied words.",async()=>{
    const initial=await ingest(base);
    snapshot=hash(base);
    assert.deepEqual(load(base).words,words);
    assert.equal(initial.frames,120);
    [first,second]=initial.scenes.map(s=>s.id);
    const search={project:base,baseRevision:initial.revision,queries:["Kay"]};
    const list=await call("select_excerpts",search);
    assert.deepEqual(list.choices,[{choice:1,text:"Kay um speaks"}]);
    const pick={...search,shortlistId:list.shortlistId,ids:[1]};
    await call("select_excerpts",{...pick,queries:["speaks"]},"INVALID_EDIT");
    const {excerpts}=await call("select_excerpts",pick);
    assert.equal(excerpts.length,1);
    const request={project:base,...excerpts[0].request};
    const plan=await call("plan_edit",request);
    assert.equal(plan.frames,57);
    const saved=await call("apply_edit",{...request,filename:"excerpt.json"});
    assert.equal(saved.revision,plan.revision);
    await render("excerpt.json","excerpt.mp4",[57,0]);
    const sample=audio("excerpt.mp4");
    assert.ok(peak(sample,0,0.95)<100 && peak(sample,1.1,1.85)>500);
  });
  await task("Trim the first half second and check sync.",async row=>{
    await apply("trim.json",[{op:"trim_scene",id:first,start:0.5,end:2}]);
    assert.equal((await inspect("trim.json")).scenes[0].start,0.5);
    await render("trim.json","trim.mp4",[45,60]);
    const samples=audio("trim.mp4");
    let i=0;
    while (i<samples.length/2 && Math.abs(samples.readInt16LE(i*2))<500) i++;
    row.markerSeconds=i/8000;
    assert.ok(Math.abs(row.markerSeconds-0.5)<=1/30);
  });
  await task("Move the silent blue recording first.",async()=>{
    await apply("move.json",[{op:"move_scene",id:second,toIndex:0}]);
    await render("move.json","move.mp4",[60,60],true);
    const pcm=audio("move.mp4");
    assert.ok(peak(pcm,0,1.98)<100 && peak(pcm,3.2,3.9)>500);
  });
  await task("Correct Kay to Kai without changing timing.",async()=>{
    await apply("name.json",correct);
    const expected=load(base);
    expected.words[0].word="Kai";
    assert.deepEqual(load("name.json"),expected);
    await render("name.json","name.mp4");
    assert.ok(pixels("name.mp4").some(v=>v>150));
  });
  await task("Remove only the hesitation.",async row=>{
    const {head}=await call("edit_history",{project:base});
    const request={project:base,baseRevision:head.revision,generation:head.generation,requestId:"remove-um",
      operations:[{op:"remove_words",indexes:[1]}]};
    const commit=await call("commit_edit",request);
    assert.equal((await call("commit_edit",request)).replayed,true);
    row.retries++;
    await call("checkout_edit",{project:base,generation:1,filename:"removed.json"});
    const cut=load("removed.json");
    assert.deepEqual(cut.scenes.slice(0,2).map(s=>[s.start,s.end]),[[0,0.8],[1.1,2]]);
    assert.deepEqual(cut.scenes[2],load(base).scenes[1]);
    assert.deepEqual(cut.removedWordIndexes,[1]);
    assert.deepEqual(cut.words,words);
    await render("removed.json","removed.mp4",[51,60]);
    const restored=await call("commit_edit",{project:base,generation:1,baseRevision:commit.head.revision,
      requestId:"restore-um",restoreGeneration:0});
    assert.equal(restored.head.revision,head.revision);
    row.status="pending";
    row.pending="Human review of natural speech join on permissioned footage";
  });
  await task("Disable captions without changing source audio.",async()=>{
    await apply("off.json",off);
    await render("off.json","off.mp4");
    assert.ok(!pixels("off.mp4").some(v=>v>150));
    assert.deepEqual(audio("off.mp4"),audio("name.mp4"));
  });
  await task("Recover from a stale revision.",async row=>{
    await call("apply_edit",{...await bound(base),project:"name.json",operations:off,filename:"stale.json"},"STALE_REVISION");
    assert.ok(!existsSync(file("stale.json")));
    row.retries++;
    await apply("retry.json",off,"name.json");
    assert.equal(load("retry.json").words[0].word,"Kai");
    assert.equal(load("retry.json").captions,false);
  });
  await task("Reject the whole batch when a scene ID is unknown.",async()=>{
    await apply("bad.json",[...off,{op:"remove_scene",id:"absent"}],base,"INVALID_EDIT");
    assert.ok(!existsSync(file("bad.json")));
  });
  await task("Detect and repair seeded text overflow.",async row=>{
    const frames=[9,15,24,30];
    async function audit(project) {
      const report=await call("audit_edit",{...await bound(project),frames});
      assert.deepEqual(report.sampledFrames,frames);
      return report.issues.map(i=>[i.code,i.element,i.startFrame]);
    }
    const lower=text=>[{op:"add_lower_third",id:first,text,frame:10,durationFrames:20}];
    await apply("broken.json",lower("Kai\nProducer\nDirector"));
    row.issues=await audit("broken.json");
    assert.deepEqual(row.issues.filter(i=>i[0]==="TEXT_OVERFLOW"),[["TEXT_OVERFLOW","motion-0-0",15],["TEXT_OVERFLOW","motion-0-0",24]]);
    assert.ok(row.issues.every(i=>i[2]===15 || i[2]===24));
    await apply("repaired.json",lower("Kai"));
    assert.deepEqual(await audit("repaired.json"),[]);
    assert.deepEqual(await audit(base),[]);
  });
  await task("Re-export a corrected name and reuse the unchanged scene.",async()=>{
    for (const id of ["a","b"]) copyFileSync(file(id+".mp4"),file("fresh-"+id+".mp4"));
    await ingest("approved.json",["fresh-a.mp4","fresh-b.mp4"]);
    const before=await render("approved.json","before.mp4");
    assert.equal(before.rendered.length,2);
    const approved=["approved.json","before.mp4"].map(hash);
    await apply("revision.json",correct,"approved.json");
    const after=await render("revision.json","after.mp4");
    assert.deepEqual(after.rendered,[first]);
    assert.deepEqual(after.reused,[second]);
    assert.notDeepEqual(pixels("before.mp4"),pixels("after.mp4"));
    assert.deepEqual(audio("before.mp4"),audio("after.mp4"));
    assert.deepEqual(["approved.json","before.mp4"].map(hash),approved);
  });
  return results;
}
