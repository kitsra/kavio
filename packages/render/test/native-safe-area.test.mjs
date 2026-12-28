import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {evaluateLayer,resolveLayout} from "@kitsra/kavio-core";
import {compileNativeScene,getNativeRenderSupport,renderComposition} from "../dist/index.js";

const nativeBinary=process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
function fixture(safeArea) {
  return {version:"0.1",composition:{width:320,height:200,fps:30,durationFrames:1,background:"#000"},assets:{},
    layers:[{id:"words",type:"caption",safeArea,size:{width:160,height:40},startFrame:0,durationFrames:1,
      source:{kind:"inline",cues:[{startFrame:0,endFrame:1,text:"Active"}]},
      style:{fontFamily:"Inter",fontSize:18,align:"center",color:"#fff",background:"#f00"}}],
    exports:[{name:"poster",format:"png",width:320,height:200,frame:0}]};
}

test("caption safe areas have a single layout in core and native state",()=>{
  for(const [area,x,y,anchorY] of [[undefined,160,184,1],["bottom",160,184,1],["top",160,16,0],["center",160,100,0.5],[{x:100,y:140},100,140,0.5]]){
    const doc=fixture(area);
    const layer=doc.layers[0];
    const layout=resolveLayout(layer,doc.composition);
    assert.deepEqual(layout.position,{x,y});
    assert.deepEqual(layout.anchor,{x:0.5,y:anchorY});
    assert.deepEqual(evaluateLayer(layer,0,doc.composition).topLeft,layout.topLeft);
    const native=compileNativeScene(doc).layers[0];
    assert.deepEqual(native.anchor,[0.5,anchorY]);
    assert.deepEqual([native.states[0].x,native.states[0].y],[x,y]);
    layer.position={x:7,y:19};
    assert.deepEqual(evaluateLayer(layer,0,doc.composition).topLeft,{x:7,y:19});
  }
});

test("safe area supplies width at layout and evaluation time only for implicit placement",()=>{
  const doc=fixture("center");
  const layer=doc.layers[0];
  delete layer.size.width;
  assert.equal(resolveLayout(layer,doc.composition).size.width,275);
  assert.equal(evaluateLayer(layer,0,doc.composition).topLeft.x,22.5);
  assert.equal(compileNativeScene(doc).layers[0].width,275);
  layer.anchor="center";
  assert.equal(resolveLayout(layer,doc.composition).size.width,null);
  assert.equal(getNativeRenderSupport(doc).ok,false);
  delete layer.anchor;
  delete layer.size;
  assert.equal(getNativeRenderSupport(doc).ok,false);
});

test("implicit height is reserved for stable, integer line boxes",()=>{
  const doc=fixture("center");
  const layer=doc.layers[0];
  delete layer.size;
  Object.assign(layer.style,{wrap:false,fontSize:16,lineHeight:1.25,padding:4});
  const cue=layer.source.cues[0];
  cue.text="One\nTwo";
  assert.equal(compileNativeScene(doc).layers[0].height,48);
  assert.equal(evaluateLayer(layer,0,doc.composition).topLeft.y,76);
  for(const patch of [{wrap:true},{lineHeight:1.11},{maxCharsPerLine:3},{maxLines:1}]) {
    assert.equal(resolveLayout({...layer,style:{...layer.style,...patch}},doc.composition).size.height,null);
  }
  for(const patch of [{startFrame:1},{endFrame:0},{text:"One\n"},{words:[{text:"Word",startFrame:0,endFrame:1}]}]) {
    assert.equal(resolveLayout({...layer,source:{kind:"inline",cues:[{...cue,...patch}]}},doc.composition).size.height,null);
  }
});

function inferredCaptionDocument({cues,highlight,background}) {
  return {version:"0.1",composition:{width:400,height:200,fps:30,durationFrames:6,background:"#000"},assets:{},
    layers:[{id:"caption",type:"caption",safeArea:"bottom",startFrame:0,durationFrames:6,
      source:{kind:"inline",cues},
      style:{fontFamily:"Inter",fontSize:16,lineHeight:1.25,padding:4,wrap:false,align:"center",color:"#fff",background,
        ...(highlight&&{highlight})}}],
    exports:[{name:"poster",format:"png",width:400,height:200,frame:0}]};
}

async function renderedCaptionPixels(doc,frame,mode,dir) {
  doc.exports[0].frame=frame;
  const options=mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode,nativeBinary};
  const output=await renderComposition(doc,{...options,preset:"poster",outDir:dir,outputName:`${mode}-${frame}.png`});
  assert.ok(output.ok,JSON.stringify(output.errors));
  const pixels=execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",["-v","error","-i",output.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-"]);
  assert.equal(pixels.length,400*200*3);
  return pixels;
}

function rgbAt(pixels,x,y) { return pixels.subarray((y*400+x)*3,(y*400+x+1)*3); }

test("inferred caption height is stable across contiguous one-line inline cues",async t=>{
  const doc=inferredCaptionDocument({cues:[
    {startFrame:0,endFrame:3,text:"First cue"},
    {startFrame:3,endFrame:6,text:"Second cue"}
  ],background:"#f00"});
  const layer=doc.layers[0];
  assert.equal(resolveLayout(layer,doc.composition).size.height,28);
  assert.equal(evaluateLayer(layer,0,doc.composition).topLeft.y,156);
  const planned=compileNativeScene(doc).layers[0];
  assert.equal(planned.height,28);
  assert.deepEqual(planned.content.captions.map(sample=>[sample.frame,sample.text]),[[0,"First cue"],[3,"Second cue"]]);
  if(!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const dir=await mkdtemp(join(tmpdir(),"kavio-safe-area-cues-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]) {
    for(const frame of [0,2,3,5]) {
      const pixels=await renderedCaptionPixels(doc,frame,mode,dir);
      // 86% of 400 is 344 px, centered at x=200. The inferred 28 px box is
      // bottom-anchored at y=184 and must not flicker at cue boundaries.
      let bad=0;
      for(let y=0;y<200;y++) for(let x=0;x<400;x++) {
        const red=pixels[(y*400+x)*3]>127;
        if(red !== (x>=28 && x<372 && y>=156 && y<184)) bad++;
      }
      assert.equal(bad,0,`${mode} frame ${frame}`);
    }
  }
});

test("unscaled active-word timing preserves inferred single-line caption geometry",async t=>{
  const doc=inferredCaptionDocument({cues:[{startFrame:0,endFrame:6,text:"START FINISH",words:[
    {text:"START",startFrame:0,endFrame:3},{text:"FINISH",startFrame:3,endFrame:6}
  ]}],highlight:{mode:"word",color:"#00ff00",scale:1},background:"#0010d0"});
  const layer=doc.layers[0];
  assert.equal(resolveLayout(layer,doc.composition).size.height,28);
  const planned=compileNativeScene(doc).layers[0];
  assert.equal(planned.height,28);
  assert.deepEqual(planned.content.captions.map(sample=>[sample.frame,sample.highlights]),[[0,[[0,5]]],[3,[[6,12]]]]);
  if(!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const dir=await mkdtemp(join(tmpdir(),"kavio-safe-area-words-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]) {
    const centroids=[];
    for(const frame of [0,2,3,5]) {
      const pixels=await renderedCaptionPixels(doc,frame,mode,dir);
      const top=rgbAt(pixels,200,156), outside=rgbAt(pixels,200,155);
      assert.ok(top[2]>150 && top[0]<80,`${mode} frame ${frame}: inferred box background`);
      assert.ok(outside.every(value=>value<20),`${mode} frame ${frame}: no box above inferred height`);
      let count=0,total=0;
      for(let y=156;y<184;y++) for(let x=28;x<372;x++) {
        const pixel=rgbAt(pixels,x,y);
        if(pixel[1]>110 && pixel[0]<90 && pixel[2]<90) { count++; total+=x; }
      }
      assert.ok(count>5,`${mode} frame ${frame}: active word must be green`);
      centroids.push(total/count);
    }
    assert.ok(Math.abs(centroids[0]-centroids[1])<2,`${mode}: first active word timing drift`);
    assert.ok(Math.abs(centroids[2]-centroids[3])<2,`${mode}: second active word timing drift`);
    assert.ok(centroids[0]+8<centroids[2],`${mode}: green paint must move to the second word`);
  }
});

for (const [width,left,height] of [[320,80,40],[400,28,40],[500,35,28],[600,42,48]]) {
test(`bottom caption box occupies the same exact pixels in browser and native PNG at width ${width}`,async t=>{
  const doc=fixture("bottom");
  doc.composition.width=doc.exports[0].width=width;
  if (width===400) delete doc.layers[0].size.width;
  if(width>=500){
    delete doc.layers[0].size;
    Object.assign(doc.layers[0].style,{fontSize:16,lineHeight:1.25,padding:4,wrap:false});
    if(width===600) doc.layers[0].source.cues[0].text="One\nTwo";
  }
  if(!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const dir=await mkdtemp(join(tmpdir(),"kavio-safe-area-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]) {
    const options=mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode,nativeBinary};
    const output=await renderComposition(doc,{...options,preset:"poster",outDir:dir,outputName:mode+".png"});
    assert.ok(output.ok,JSON.stringify(output.errors));
    const pixels=execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",["-v","error","-i",output.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-"]);
    assert.equal(pixels.length,width*200*3);
    let bad=0;
    for(let i=0;i<width*200;i++){
      const x=i%width,y=Math.floor(i/width);
      if ((pixels[i*3]>127)!==(x>=left && x<width-left && y>=184-height && y<184)) bad++;
    }
    assert.equal(bad,0,mode);
  }
});
}

test("height inference leaves gaps, overlaps and changing line counts to intrinsic layout",()=>{
  const first={startFrame:0,endFrame:3,text:"First"};
  const second={startFrame:3,endFrame:6,text:"Second"};
  const height=(cues,highlight)=>{
    const doc=inferredCaptionDocument({cues,highlight,background:"#000"});
    return resolveLayout(doc.layers[0],doc.composition).size.height;
  };
  for (const patch of [{startFrame:4},{startFrame:2},{text:"Two\nlines"},{text:"Next\n"},{endFrame:5}])
    assert.equal(height([first,{...second,...patch}]),null);
  const words=[{text:"First",startFrame:0,endFrame:3}];
  assert.equal(height([{...first,words},second],{mode:"word",scale:1.2}),null);
  assert.equal(height([{...first,words:[{...words[0],text:"Two\nlines"}]},second],{mode:"word"}),null);
  assert.equal(height([first,second]),28);
  assert.equal(height([first,second].map(cue=>({...cue,text:"Two\nlines"}))),48);
  const cues=Array.from({length:65},(_,startFrame)=>({startFrame,endFrame:startFrame+1,text:"One"}));
  assert.equal(height(cues),null);
});

test("variable caption samples keep the rotated anchor through leading and trailing silence",()=>{
  const doc=inferredCaptionDocument({cues:[{startFrame:1,endFrame:3,text:"First"},{startFrame:3,endFrame:5,text:"Two\nlines"}],background:"#fff"});
  const layer=doc.layers[0];
  Object.assign(layer,{size:{width:240},anchor:"center",position:{x:200,y:100},rotation:90,scale:2});
  layer.style.padding=0;
  const compiled=compileNativeScene(doc).layers[0];
  assert.equal(compiled.height,40);
  assert.deepEqual(compiled.content.captions.map(s=>[s.frame,s.boxHeight]),[[0,0],[1,20],[3,40],[5,0]]);
  assert.deepEqual(compiled.states.map(s=>[s.frame,s.x,Math.round(s.y)]),[[0,160,100],[1,180,100],[3,200,100],[5,160,100]]);
  layer.effects=[{type:"blur",radius:2}];
  assert.match(getNativeRenderSupport(doc).reason,/explicit caption height/);
  layer.size.height=40;
  assert.equal(getNativeRenderSupport(doc).ok,true);
  assert.ok(compileNativeScene(doc).layers[0].content.captions.every(s=>!("boxHeight" in s)));
});

test("inference rejects overlapping cues and budgets the largest visible box",()=>{
  const doc=inferredCaptionDocument({cues:[{startFrame:0,endFrame:4,text:"First"},{startFrame:3,endFrame:5,text:"Two\nlines"}],background:"#fff"});
  assert.equal(getNativeRenderSupport(doc).ok,false);
  doc.layers[0].source.cues[1].startFrame=4;
  assert.equal(getNativeRenderSupport(doc).ok,true);
  doc.layers[0].source.cues[1].text="many\n".repeat(110)+"lines";
  assert.equal(getNativeRenderSupport(doc).ok,false);
});

test("long transcripts use bounded plan inference without changing static layout",()=>{
  const cues=Array.from({length:1800},(_,i)=>({startFrame:i*30,endFrame:i*30+25,text:"Hello"}));
  const doc=inferredCaptionDocument({cues,background:"#fff"});
  doc.composition.durationFrames=doc.layers[0].durationFrames=54000;
  assert.equal(resolveLayout(doc.layers[0],doc.composition).size.height,null);
  const compiled=compileNativeScene(doc).layers[0];
  assert.equal(compiled.content.captions.length,3600);
  assert.deepEqual(compiled.content.captions.slice(-2).map(s=>[s.frame,s.boxHeight]),[[53970,28],[53995,8]]);
  doc.layers[0].source.cues=Array.from({length:4097},(_,i)=>({startFrame:i,endFrame:i+1,text:"One"}));
  assert.equal(getNativeRenderSupport(doc).ok,false);
});
