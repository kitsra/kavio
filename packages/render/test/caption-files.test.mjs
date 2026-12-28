import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, writeFile, rm, symlink, truncate} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
import {resolveCaptionFiles, renderComposition} from "../dist/index.js";
import {validateComposition} from "@kitsra/kavio-schema";
import {evaluateCaptionState} from "@kitsra/kavio-core";
const srt="1\n00:00:00,100 --> 00:00:00,300\nFirst\n";
const vtt="WEBVTT\n\n00:00:00.100 --> 00:00:00.300\nFirst\n";
const fixture=async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-caption-files-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,"project");
  await mkdir(root);
  await writeFile(join(root,"titles.srt"),srt);
  await writeFile(join(root,"titles.vtt"),vtt);
  const doc={version:"0.1",composition:{width:160,height:90,fps:10,durationFrames:5,background:"#000000"},
    assets:{words:{type:"subtitle",src:"titles.srt"}},
    layers:[{id:"words",type:"caption",startFrame:1,durationFrames:4,position:{x:0,y:0},size:{width:160,height:90},
      style:{fontFamily:"Inter",fontSize:24,color:"#ffffff"},source:{kind:"srt",asset:"words"}}],
    exports:[{name:"video",format:"mp4",width:160,height:90}]};
  return {dir,root,doc};
};

test("local SRT and WebVTT share immutable layer-local half-open cue timing",async t=>{
  const {root,doc}=await fixture(t);
  for(const kind of ["srt","vtt","asset"]){
    doc.layers[0].source.kind=kind;
    doc.assets.words.src=kind==="srt"?"titles.srt":"titles.vtt";
    assert.ok(validateComposition(doc).ok,JSON.stringify(validateComposition(doc)));
    const copy=structuredClone(doc);
    const resolved=await resolveCaptionFiles(doc,root);
    assert.deepEqual(doc,copy);
    assert.deepEqual([0,1,2,3].map(frame=>evaluateCaptionState(resolved.layers[0].source,frame).visible),[false,true,true,false]);
  }
});

test("file captions reject missing scope, escapes, malformed, oversized and mismatched input",async t=>{
  const {root,dir,doc}=await fixture(t);
  await assert.rejects(resolveCaptionFiles(doc),/subtitleRoot/);
  const bad=await renderComposition(doc,{preset:"video",outDir:dir});
  assert.equal(bad.ok,false);
  assert.match(bad.errors[0].message,/subtitleRoot/);
  await writeFile(join(dir,"private.srt"),srt);
  await symlink(join(dir,"private.srt"),join(root,"escape.srt"));
  await writeFile(join(root,"bad.srt"),new Uint8Array([0xff,0xff]));
  await truncate(join(root,"titles.srt"),4194305);
  for(const src of ["escape.srt","../private.srt","bad.srt","titles.srt","titles.vtt","missing.srt"]){
    doc.assets.words.src=src;
    await assert.rejects(resolveCaptionFiles(doc,root));
  }
});

test("CLI inspection and native and browser exports use file cues on the exact output frames",async t=>{
  const {root,doc}=await fixture(t);
  const file=join(root,"project.json");
  await writeFile(file,JSON.stringify(doc));
  const cli=fileURLToPath(new URL("../../cli/dist/index.js",import.meta.url));
  const report=JSON.parse(execFileSync(process.execPath,[cli,"inspect",file,"--json"]));
  assert.equal(report.summary.nativeRender.ok,true,JSON.stringify(report));
  for(const renderMode of ["native","browser-overlay"]){
    const result=await renderComposition(doc,{preset:"video",renderMode,subtitleRoot:root,outDir:root,outputName:renderMode+".mp4"});
    assert.ok(result.ok,JSON.stringify(result));
    const frames=execFileSync("ffmpeg",["-v","error","-i",result.outputPath,"-pix_fmt","gray","-f","rawvideo","-"]);
    const pixels=160*90;
    assert.equal(frames.length,pixels*5);
    assert.deepEqual([0,1,2,3,4].map(n=>frames.subarray(n*pixels,(n+1)*pixels).some(value=>value>140)),[false,false,true,true,false]);
  }
});
