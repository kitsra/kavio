import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { recording, verify } from "../benchmarks/agent-editing/cuts.mjs";

export async function hostLoop(media,invoke,policy) {
  const calls = [];
  let turn=0;
  async function call(tool,args,expected,limited=false) {
    const response = await invoke(tool,args,limited,turn);
    const data = JSON.parse(response.content[0].text);
    const code = response.isError ? data[0].code : "ok";
    calls.push({tool,code});
    assert.equal(Boolean(response.isError),Boolean(expected),tool+" returned "+code);
    assert.equal(code,expected??"ok",tool);
    return data;
  }
  const file = name=>join(media,name);
  const absent = path=>assert.rejects(stat(path),{code:"ENOENT"});
  let selection=await policy?.select(0);
  let steps=selection?.steps.slice();
  const next=tool=>steps ? steps.shift() : tool;
  const blocked = await call("doctor_edit",{},undefined,true);
  assert.ok(blocked.workflows["render-video"].blockers.includes("ffmpeg"));
  assert.ok(blocked.checks.some(c=>c.id==="ffmpeg" && !c.available && c.hint.includes("PATH")));
  await policy?.diagnose(blocked);
  const doctor = await call(next("doctor_edit"),{});
  assert.ok(doctor.workflows["render-video"].ready,"FFmpeg and ffprobe must be on PATH");
  makeRecording(media);
  const source = await readFile(file("take.mp4"));
  let project = "original.json";
  const original = await call(next("ingest_edit"),{project,recordings:["take.mp4"],noSpeech:true,fps:24});
  assert.equal(original.frames,72);
  // Only the scripted transport drill prescribes identification. Model-led
  // evaluations must choose their own tools.
  const sourceDigest = policy ? undefined :
    (await call("identify_edit",{project,baseRevision:original.revision})).sourceDigest;
  if (!policy) assert.match(sourceDigest,/^[a-f0-9]{64}$/);
  const snapshot = await readFile(file(project));
  const edits = [];
  for (const [label,start,end] of [["first",0.5,3],["follow-up",0,2.5]]) {
    turn=edits.length;
    if (policy && edits.length) {
      selection=await policy.select(1,{start:edits[0].firstFrame/24,end:(edits[0].lastFrame+1)/24});
      steps=selection.steps.slice();
      if (steps[0]==="doctor_edit") {
        const ready=await call(steps.shift(),{});
        assert.ok(ready.workflows["render-video"].ready,"Cannot revise without video prerequisites");
      }
    }
    const inspected = !edits.length && steps?.[0]==="plan_edit" ? original :
      await call(next("inspect_edit"),{project});
    assert.match(inspected.revision,/^[a-f0-9]{64}$/);
    assert.equal(inspected.scenes.length,1);
    assert.ok(inspected.scenes[0].id);
    assert.equal(inspected.revision,edits.at(-1)?.revision??original.revision);
    const id = inspected.scenes[0].id;
    const request = {project,baseRevision:inspected.revision,operations:[selection ?
      {op:selection.op,id,start:selection.start,end:selection.end} : {op:"set_scene_range",id,start,end}]};
    const filename = label+".json";
    if (edits.length) {
      await call("apply_edit",{...request,baseRevision:original.revision,filename},"STALE_REVISION");
    } else {
      await call("apply_edit",{...request,filename:"../outside.json"},"INVALID_EDIT");
      await absent(file("../outside.json"));
    }
    const plan = await call(next("plan_edit"),request);
    await absent(file(filename));
    assert.deepEqual(plan.diff.trimmed,[{id,from:[inspected.scenes[0].start,inspected.scenes[0].end],to:[start,end]}]);
    const applied = await call(next("apply_edit"),{...request,filename});
    assert.equal(applied.revision,plan.revision);
    project = filename;
    if (steps?.[0]==="inspect_edit") {
      const saved=await call(steps.shift(),{project});
      assert.equal(saved.revision,applied.revision);
      assert.equal(saved.scenes.length,1);
      assert.deepEqual([saved.scenes[0].start,saved.scenes[0].end],[start,end]);
    }
    const output = {project,baseRevision:applied.revision,filename:label+".mp4"};
    if (!edits.length) {
      await call("render_edit",output,"EDIT_FAILED",true);
      await absent(file(output.filename));
    }
    if (sourceDigest && edits.length) {
      await call("render_edit",{...output,expectedSourceDigest:"0".repeat(64)},"SOURCE_MISMATCH");
      await absent(file(output.filename));
    }
    const rendered = await call(next("render_edit"),sourceDigest ? {...output,expectedSourceDigest:sourceDigest} : output);
    if (sourceDigest) assert.equal(rendered.sourceDigest,sourceDigest);
    assert.equal(rendered.frames,60);
    assert.equal(rendered.revision,applied.revision);
    assert.match(rendered.sha256,/^[a-f0-9]{64}$/);
    const review={...output,expectedSha256:rendered.sha256};
    for (const tool of steps??["audit_edit_export","storyboard_edit"]) {
      if (tool==="audit_edit_export") {
        const audit=await call(tool,review);
        assert.equal(audit.sha256,rendered.sha256);
        assert.equal(audit.passed,true);
      }
      else {
        assert.equal(tool,"storyboard_edit");
        const frames = [0,59];
        const board = await call(tool,{...review,folder:label+"-board",frames});
        assert.equal(board.sha256,rendered.sha256);
        assert.deepEqual(board.samples.map(s=>s.frame),frames);
      }
    }
    assert.equal(verify(file(output.filename),[[0,start*24,60]],false,{audioClock:true}),60);
    edits.push({revision:applied.revision,firstFrame:start*24,lastFrame:end*24-1,frames:60,backends:rendered.backends});
  }
  assert.ok(source.equals(await readFile(file("take.mp4"))));
  assert.ok(snapshot.equals(await readFile(file("original.json"))));
  assert.equal(verify(file("first.mp4"),[[0,12,60]],false,{audioClock:true}),60);
  assert.equal((await call("inspect_edit",{project:"first.json"})).revision,edits[0].revision);
  const cues=[{startFrame:12,endFrame:24,text:"Fáilte"}];
  const format={format:"srt",fps:24};
  const {text}=await call("convert_subtitles",{...format,cues});
  assert.deepEqual((await call("convert_subtitles",{...format,text})).cues,cues);
  const clip=JSON.parse(await readFile(file(project),"utf8"));
  const {timeline}=await call("convert_otio",{project:clip,urls:["take.mp4"]});
  const catalog={recordings:[{source:"take.mp4",url:"take.mp4",duration:3,audio:true}],width:320,height:180,fps:24};
  const restored=await call("convert_otio",{timeline,catalog});
  assert.deepEqual(restored.project.scenes.map(s=>[s.start,s.end]),[[0,2.5]]);
  // An invalid relative source exercises dispatch without creating a proxy.
  await call("create_video_proxy",{source:"take.mp4",filename:"preview.mp4"},"MCP_INPUT_INVALID");
  return {calls,original:original.revision,edits,...(sourceDigest && {sourceDigest}),sourceAndProjectUnchanged:true,
    missingFfmpeg:{blocked:true,recoveryHint:true,exportAbsent:true}};
}

export function makeRecording(media) {
  recording(join(media,"take.mp4"),0,3,{audioClock:true});
}
