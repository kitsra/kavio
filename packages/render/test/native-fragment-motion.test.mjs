import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {compileNativeScene,getNativeRenderSupport,renderComposition,streamNativeFrames} from "../dist/index.js";

const binary=process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url));
const width=320,height=128,stride=width*height*3;
function fixture(type,extra={},text="K") {
  return {version:"0.1",composition:{width,height,fps:30,durationFrames:10,background:"#000"},assets:{},
    layers:[{id:"heading",type:"text",text,startFrame:0,durationFrames:10,anchor:"top-left",position:{x:0,y:0},
      size:{width,height},style:{fontFamily:"Inter",fontSize:32,color:"#fff",align:"center",padding:24},
      textMotion:{type,split:"word",durationFrames:5,staggerFrames:2,easing:"linear",amount:16,...extra}}],
    exports:[{name:"poster",format:"png",width,height,frame:2}]};
}
const samples=doc=>compileNativeScene(doc).layers[0].content.captions;
test("cascade and tracking compile layer-local sparse UTF-8 ranges with centered and reversed order",()=>{
  const doc=fixture("cascade",{origin:"end",direction:"right"},"Hé 水");
  doc.layers[0].startFrame=2;
  doc.layers[0].durationFrames=8;
  const plan=samples(doc);
  assert.deepEqual(plan.map(s=>s.frame),[2,3,4,5,6,7,8]);
  assert.deepEqual(plan[1].visible,[[4,7]]);
  assert.deepEqual(plan[1].motion,[{range:[4,7],x:-12,y:0,opacity:0.25}]);
  assert.deepEqual(plan[3].motion.map(p=>p.range),[[0,3],[4,7]]);
  assert.deepEqual(plan.at(-1).visible,[[0,7]]);
  assert.equal(plan.at(-1).motion,undefined);
  const tracking=samples(fixture("trackingIn",{origin:"center",split:"char"},"ABC"));
  assert.deepEqual(tracking[0].visible,[[1,2]]);
  assert.deepEqual(tracking[3].motion.map(p=>p.x),[-24,4,24]);
  assert.deepEqual(samples(fixture("cascade",{split:"line"},"A\r\nB"))[2].motion[1].range,[3,4]);
  const short=fixture("cascade",{durationFrames:1},"A B");
  short.composition.durationFrames=1;
  assert.deepEqual(samples(short).map(s=>s.frame),[0]);
});

test("fragment preflight bounds moving runs, displacement and sample counts without expanding idle frames",()=>{
  assert.match(getNativeRenderSupport(fixture("trackingIn",{amount:17000})).reason,/offsets/);
  assert.match(getNativeRenderSupport(fixture("cascade",{split:"char",staggerFrames:0},"X".repeat(300))).reason,/128 simultaneous/);
  const long=fixture("cascade",{split:"char",staggerFrames:30000},"XY");
  long.composition.durationFrames=long.layers[0].durationFrames=60000;
  assert.equal(samples(long).length,10);
  long.layers[0].textMotion.durationFrames=20000;
  assert.match(getNativeRenderSupport(long).reason,/16,384 samples/);
});

async function rgb(doc,compositor,frameWindow) {
  const chunks=[];
  await streamNativeFrames({scene:compileNativeScene(doc),binary,compositor,frameWindow,onChunk:async chunk=>chunks.push(chunk)});
  return Buffer.concat(chunks);
}
function measure(frame) {
  let total=0,x=0,y=0;
  for(let i=0;i<width*height;i++){
    const ink=frame[3*i];
    total+=ink; x+=ink*(i%width); y+=ink*Math.floor(i/width);
  }
  return {total,x:x/total,y:y/total};
}
test("native fragment motion translates and fades shaped glyphs, seeks and settles exactly on static ink",{skip:!existsSync(binary)},async()=>{
  for (const backend of process.platform==="darwin"?["cpu","metal"]:["cpu"]) {
    for(const type of ["cascade","trackingIn"]) {
      const doc=fixture(type);
      const full=await rgb(doc,backend);
      const half=measure(full.subarray(2*stride,3*stride));
      const settled=measure(full.subarray(4*stride,5*stride));
      assert.equal(full.length,10*stride);
      assert.equal(measure(full.subarray(0,stride)).total,0);
      assert.ok(Math.abs(half.total/settled.total-0.5)<0.01,JSON.stringify(half));
      assert.ok(Math.abs(half.x-settled.x-(type==="cascade"?0:8))<0.05);
      assert.ok(Math.abs(half.y-settled.y-(type==="cascade"?8:0))<0.05);
      assert.ok((await rgb(doc,backend,[2,6])).equals(full.subarray(2*stride,6*stride)));
      delete doc.layers[0].textMotion;
      const still=await rgb(doc,backend);
      assert.ok(full.subarray(4*stride).equals(still.subarray(4*stride)));
    }
  }
});

test("Chromium cascade and tracking paint the same midpoint displacement and opacity as the native plan",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-text-paint-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const type of ["cascade","trackingIn"]) {
    const doc=fixture(type);
    doc.exports[0].format="png-sequence";
    delete doc.exports[0].frame;
    const output=await renderComposition(doc,{renderMode:"browser-overlay",preset:"poster",outDir:join(dir,type)});
    assert.ok(output.ok,JSON.stringify(output.errors));
    const read=n=>measure(execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",["-v","error","-i",
      join(output.outputPath,"frame-"+String(n).padStart(5,"0")+".png"),"-pix_fmt","rgb24","-f","rawvideo","-"]));
    const half=read(2),still=read(4);
    const paint=samples(doc)[2].motion[0];
    assert.equal(read(0).total,0);
    assert.ok(Math.abs(half.total/still.total-paint.opacity)<0.02,JSON.stringify({half,still}));
    assert.ok(Math.abs(half.x-still.x-paint.x)<0.1);
    assert.ok(Math.abs(half.y-still.y-paint.y)<0.1);
  }
});

test("highlight sweep retains layout, selects sorted UTF-8 ranges and bounds simultaneous paint",()=>{
  const doc=fixture("highlightSweep",{origin:"end",intensity:0.5},"Hé 中 A");
  const plan=samples(doc);
  assert.deepEqual(plan.map(sample=>sample.sweep),[
    [[8,9]],[[4,7],[8,9]],[[4,7]],[[0,3],[4,7]],[[0,3]]
  ]);
  assert.ok(plan.every(sample=>sample.visible[0][1]===9 && sample.text===""));
  assert.deepEqual(plan[0].color,[255,214,0,140]);
  const centered=fixture("highlightSweep",{origin:"center",split:"line",intensity:0.5},"A\r\nB\nC");
  assert.deepEqual(samples(centered).map(sample=>sample.sweep),[
    [[3,4]],[[0,1],[3,4],[5,6]],[[0,1],[5,6]],[]
  ]);
  const crowded=fixture("highlightSweep",{intensity:200,split:"char"},"A".repeat(129));
  assert.match(getNativeRenderSupport(crowded).reason,/128 simultaneous/);
  const sparse=fixture("highlightSweep",{durationFrames:120},"K");
  assert.equal(samples(sparse).length,1);
});

function highlight(frame) {
  let x=0,count=0,peak=0,top=height,bottom=0;
  for(let i=0;i<width*height;i++) {
    const redness=frame[i*3]-frame[i*3+1];
    if(redness<40) continue;
    peak=Math.max(peak,redness);
    top=Math.min(top,Math.floor(i/width));bottom=Math.max(bottom,Math.floor(i/width));
    x+=i%width;
    count++;
  }
  assert.ok(count>100,"highlight should have a visible background");
  return {x:x/count,peak,top,bottom};
}

test("highlight sweep moves behind static ink across CPU, Metal and Chromium without stale pixels",{skip:!existsSync(binary)},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-sweep-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=fixture("highlightSweep",{color:"#ff000080",intensity:0.5},"AA BB");
  const positions=[];
  for(const backend of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]) {
    let frame;
    if (backend==="browser-overlay") {
      const sequence=structuredClone(doc);
      sequence.exports[0].format="png-sequence";
      delete sequence.exports[0].frame;
      const out=await renderComposition(sequence,{renderMode:backend,preset:"poster",outDir:dir});
      assert.ok(out.ok,JSON.stringify(out.errors));
      frame=n=>execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",["-v","error","-i",
        join(out.outputPath,"frame-"+String(n).padStart(5,"0")+".png"),"-pix_fmt","rgb24","-f","rawvideo","-"]);
    } else {
      const full=await rgb(doc,backend);
      frame=n=>full.subarray(n*stride,(n+1)*stride);
      assert.ok((await rgb(doc,backend,[2,5])).equals(full.subarray(2*stride,5*stride)));
    }
    const first=highlight(frame(0)),both=highlight(frame(2)),last=highlight(frame(4));
    assert.ok(first.x+15<both.x && both.x+15<last.x,JSON.stringify({backend,first,both,last}));
    assert.ok([first,both,last].every(p=>Math.abs(p.peak-128)<=1),backend);
    assert.ok(frame(4).equals(frame(9)),backend);
    positions.push([first.x,both.x,last.x]);
  }
  for(const points of positions.slice(1)) for(let i=0;i<3;i++)
    assert.ok(Math.abs(points[i]-positions[0][i])<8,JSON.stringify(positions));
});

test("the native binary rejects malformed fragment spans before output",{skip:!existsSync(binary)},async()=>{
  for (const mutate of [
    sample=>sample.motion[0].range=[1,2],
    sample=>sample.motion[0].opacity=2,
    sample=>sample.motion[0].x=16385,
    sample=>sample.motion.push(sample.motion[0]),
    sample=>sample.sweep=[[0,2]],
    sample=>delete sample.visible
  ]) {
    const scene=compileNativeScene(fixture("cascade",{},"Éclair"));
    mutate(scene.layers[0].content.captions[1]);
    let bytes=0;
    await assert.rejects(streamNativeFrames({scene,binary,compositor:"cpu",onChunk:async chunk=>{bytes+=chunk.length;}}),
      error=>/Invalid native caption samples/.test(error.message));
    assert.equal(bytes,0);
  }
});
