import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { makeFixtures, names, sky, fps } from "./fixtures.mjs";
import { recipes } from "./recipes.mjs";
import { localProvider } from "./provider.mjs";
import { analyzeEdit, auditMedia, commitEdit, checkoutEdit, editHistory, inspectEdit, planEdits,
  reframeEdit, renderEdit, searchEdit, storyboardFrames, createStoryboard, composition } from "../../packages/render/editor/index.mjs";
import { reviewHtml } from "../../packages/cli/editor/project.mjs";

const [folder, only] = process.argv.slice(2);
if (!folder || (only && !recipes.some(r => r.id === only))) throw new Error("Provide a new folder and optional recipe number 01–20.");
const root = resolve(folder);
await mkdir(root, { mode:0o700 });
const file = name => join(root,name);
const save = (name, value) => writeFile(file(name), typeof value === "string" ? value : JSON.stringify(value,null,2)+"\n",
  { flag:"wx",mode:0o600 });
const ff = (...args) => execFileSync("ffmpeg", ["-nostdin","-v","error","-xerror",...args],{cwd:root,timeout:60000});
const base = await makeFixtures(root);
const paths = base.sources.map(item => file(item.source));
await save("base.json",base);
await save("base.html",await reviewHtml(base));

function planned(project, operations) {
  const request = { baseRevision:inspectEdit(project).revision, operations };
  const result = planEdits(project,request,paths);
  return { project:result.project, request };
}

async function prepare({id, action}) {
  if (Array.isArray(action)) {
    const input = id === "02" ? planned(base,recipes[0].action).project : base;
    if (id === "02" && only) {
      await save("01.json",input);
      await save("01.html",await reviewHtml(input));
    }
    return planned(input,action);
  }
  const baseRevision = inspectEdit(base).revision;
  if (action === "search") {
    const { matches:[hit] } = searchEdit(base,baseRevision,"coast");
    const {offset} = base.sources[hit.sourceIndex];
    return planned(base,[{op:"remove_scene",id:"Ridge"},{op:"remove_scene",id:"City"},
      {op:"trim_scene",id:"Coast",start:offset+hit.start,end:offset+hit.end}]);
  }
  if (action === "history") {
    const anchor = file("base.json");
    const request = { generation:0, requestId:"remove", baseRevision, operations:recipes[4].action };
    const first = await commitEdit(anchor,request);
    assert.ok((await commitEdit(anchor,request)).replayed);
    const restore = { generation:1, requestId:"undo", baseRevision:first.head.revision, restoreGeneration:0 };
    await commitEdit(anchor,restore);
    const state = await editHistory(anchor);
    assert.equal(state.head.generation,2);
    assert.equal(state.head.revision,baseRevision);
    await checkoutEdit(anchor,2,file("restored.json"));
    return { project:JSON.parse(await readFile(file("restored.json"),"utf8")), request:[request,restore] };
  }
  const targets = [0.49,0.5,0.68];
  const options = { baseRevision,width:270,height:480,
    sources:targets.map(x=>({ overrides:[{ start:0,end:2,x,y:0.5 }] })) };
  if (action === "provider") {
    options.analysis = await localProvider(provider => analyzeEdit(base,paths,file(".kavio-analysis"),
      { providers:paths.map(()=>provider) }));
    options.sources = targets.map(x=>({ samples:Array.from({length:8},(_,i)=>({ time:i/4,
      faces:[{ x:x-0.06,y:0.36,width:0.12,height:0.22,speaker:"narrator" }] })) }));
    // Synthetic regions stand in for detections. No person is depicted.
    options.sources[1].samples.forEach((s,i)=>{ s.faces[0].x += (i-4)*0.01; });
  }
  const result = await reframeEdit(base,paths,options);
  if (action === "provider") assert.ok(result.summary.decisions.every(row => row[0].reason === "speaker"));
  return { project:result.project, request:options };
}

function checkPictures(id,expected) {
  const rgb = ff("-i",id+".mp4","-vf","crop=32:8:(iw-32)/2:4,scale=2:2:flags=area,format=rgb24",
    "-fps_mode","passthrough","-f","rawvideo","-");
  let frame = 0;
  for (const [source,,count] of expected) {
    const reference = Buffer.from(sky[source].slice(1),"hex");
    for (let n=0;n<count;n++,frame++)
      for (let c=0;c<3;c++) assert.ok(Math.abs(rgb[frame*12+c]-reference[c])<22,
        "Unexpected sky in recipe " + id + " frame " + frame);
  }
  assert.equal(rgb.length,frame*12);
}
function checkOverlay(id,project) {
  const lower = id === "02" || id === "16";
  if (!lower && !project.captions) return;
  const frame = 14;
  const sourceFrame = Math.round(project.scenes[0].start * fps) + frame;
  const pixels = (name,n) => ff("-ss",String(n/fps),"-i",name,"-frames:v","1","-vf",
    "crop=480:100:0:170,format=rgb24","-f","rawvideo","-");
  const clean = pixels("Ridge.webm",sourceFrame);
  const edited = pixels(id+".mp4",frame);
  assert.equal(clean.length,480*100*3);
  assert.equal(edited.length,clean.length);
  let changed = 0;
  for (let i=0;i<clean.length;i+=3) if (Math.abs(clean[i]-edited[i])>50) changed++;
  assert.ok(changed>40, "Expected visible text in recipe "+id);
  if (!lower) assert.equal(project.words[0].word,"Ridge");
}
const catalogue = [];
for (const recipe of recipes.filter(r => !only || r.id === only)) {
  const { id,title,prompt,check,expected } = recipe;
  const { project,request } = await prepare(recipe);
  const info = inspectEdit(project);
  const timeline = info.scenes.map(s => [s.sourceIndex,Math.round((s.start-base.sources[s.sourceIndex].offset)*fps),s.durationFrames]);
  assert.deepEqual(timeline,expected,id);
  await save(id+".json",project);
  await save(id+".request.json",request);
  await save(id+".html",await reviewHtml(project));
  await save(id+".composition.json",composition(project,base.sources.map(s=>s.source)));
  const video = file(id+".mp4");
  const result = await renderEdit(project,paths,file(".kavio-scenes"),video);
  assert.equal(result.frames,info.frames);
  checkPictures(id,expected);
  checkOverlay(id,project);
  const audit = await auditMedia(video);
  assert.equal(audit.passed,true, JSON.stringify(audit.issues));
  const board = await createStoryboard(video,file(id+"-frames"),storyboardFrames(project,10),{maxEdge:360});
  ff("-i",video,"-an","-c:v","libvpx-vp9","-deadline","realtime","-cpu-used","7","-crf","25","-b:v","0",id+".webm");
  const row = { id,title,prompt,check,expected,project,frames:info.frames,revision:info.revision,backends:result.backends,
    shots:board.samples.map(s=>({ frame:s.frame,src:id+"-frames/"+s.file })), request,
    timeline:expected.map(([i,,frames])=>({name:names[i],frames,color:sky[i]})) };
  catalogue.push(row);
  console.log(id,title,info.frames+" frames verified");
}
await save("catalogue.json",catalogue);
const template = await readFile(new URL("./viewer.html",import.meta.url),"utf8");
await save("index.html",template.replace("/*CATALOGUE*/",()=>JSON.stringify(catalogue).replaceAll("<","\\u003c")));
