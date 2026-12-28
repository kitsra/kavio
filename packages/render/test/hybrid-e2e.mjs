import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { planStaticHybrid, renderComposition } from "../dist/index.js";
import { planRender } from "../../mcp/dist/handlers.js";
import { runCli } from "../../cli/test/helpers/run-cli.mjs";

// Named CSS colors keep the hybrid fixtures browser-only even with native procedural masks.
function fixture() {
  const shape = {type:"shape", shape:"rect", startFrame:0, durationFrames:6, size:{width:160,height:90}};
  return {version:"0.1",composition:{width:160,height:90,fps:30,durationFrames:6,background:"#000"},
    assets:{}, layers:[
      {...shape,id:"top",z:3,fill:"#00ff00",size:{width:30,height:30},position:{x:65,y:30}},
      {...shape,id:"base",z:1,fill:"#0000ff"},
      {...shape,id:"middle",z:2,startFrame:2,durationFrames:2,fill:"red",size:{width:100,height:70},
        position:{x:30,y:10},mask:{source:{kind:"procedural",type:"radialGradient",seed:3}}}
    ],exports:[{name:"test",format:"mp4",width:160,height:90,crf:12}]};
}

test("hybrid plan keeps motion on reusable surfaces and refuses changing artwork", async () => {
  const doc = fixture();
  const input = {document:doc,renderMode:"native",hybridStatic:true};
  const plan = planStaticHybrid(doc);
  assert.deepEqual(plan.planes.map(layer=>layer.id),["middle"]);
  assert.deepEqual(plan.scene.layers.map(layer=>layer.id),["base","middle","top"]);
  assert.equal(plan.scene.layers[1].content.path,"");
  assert.deepEqual(planRender(input).data.jobs[0].browserLayers,["middle"]);
  assert.equal(planRender({...input,renderMode:"auto"}).ok,false);
  doc.layers[2].keyframes={x:[{frame:0,value:30},{frame:1,value:35}]};
  assert.ok(planRender(input).ok);
  assert.deepEqual(planStaticHybrid(doc).scene.layers[1].states.map(state=>state.x),[30,35]);
  doc.layers[2].transitionIn={type:"fade",durationFrames:1};
  assert.equal(planRender(input).ok,false);
  assert.throws(()=>planStaticHybrid(doc),e=>e.path==="layers.2");
  const invalid=await renderComposition(doc,{preset:"test",renderMode:"native",hybridStatic:true});
  assert.equal(invalid.ok,false);
  assert.equal(invalid.errors[0].path,"layers.2");
});

test("hybrid capture preserves transparent pixels, native z order and half-open timing", async t => {
  const dir=await mkdtemp(join(tmpdir(),"kavio-hybrid-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc = fixture(), snapshot=JSON.stringify(doc);
  const options={preset:"test",outDir:dir};
  const hybrid=await renderComposition(doc,{...options,renderMode:"native",hybridStatic:true,outputName:"hybrid.mp4"});
  assert.ok(hybrid.ok,JSON.stringify(hybrid));
  assert.deepEqual(hybrid.native.browserLayers,["middle"]);
  assert.equal(hybrid.timings.browserLaunches,1);
  assert.notEqual(hybrid.metadata.tools.chromium.revision,"not-used");
  assert.equal(JSON.stringify(doc),snapshot);
  const browser=await renderComposition(doc,{...options,renderMode:"browser-overlay",outputName:"browser.mp4"});
  assert.ok(browser.ok,JSON.stringify(browser));
  const decode=path=>execFileSync("ffmpeg",["-v","error","-i",path,"-f","rawvideo","-pix_fmt","rgb24","-"]);
  const actual=decode(hybrid.outputPath), reference=decode(browser.outputPath);
  assert.equal(actual.length,160*90*3*6);
  assert.equal(reference.length,actual.length);
  const pixel=(bytes,f,x,y)=>[...bytes.subarray(((f*90+y)*160+x)*3,((f*90+y)*160+x)*3+3)];
  for(let f=0;f<6;f++) {
    assert.ok(pixel(actual,f,80,45)[1]>210,"topmost native plane");
    assert.ok(pixel(actual,f,10,45)[2]>210,"transparent outside plane");
    const color=pixel(actual,f,56,45);
    if(f===2||f===3) assert.ok(color[0]>80,JSON.stringify(color));
    else assert.ok(color[2]>210,JSON.stringify(color));
  }
  const mae=actual.reduce((n,value,i)=>n+Math.abs(value-reference[i]),0)/actual.length;
  assert.ok(mae<4,"decoded mean absolute error "+mae);
  const source=join(dir,"document.json");
  await writeFile(source,snapshot);
  const cli=await runCli(["render",source,"--render-mode","native","--hybrid-static","--out",dir,"--json"]);
  assert.equal(cli.status,0,cli.stdout+cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout).outputs[0].native.browserLayers,["middle"]);
});

test("static hybrid video keeps a moving native plane between two browser graphics with one launch",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-hybrid-video-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const video=join(dir,"source.mp4");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=blue:s=80x80:r=30:d=0.2","-c:v","libx264","-pix_fmt","yuv420p",video]);
  const doc=fixture();
  doc.assets.v={type:"video",src:video};
  const mask={source:{kind:"procedural",type:"radialGradient",seed:3}};
  doc.layers=[
    {...doc.layers[1],id:"under",z:0,mask,fill:"red"},
    {id:"movie",type:"video",asset:"v",fit:"fill",startFrame:0,durationFrames:6,z:1,
      size:{width:80,height:80},position:{x:0,y:5},keyframes:{x:[{frame:0,value:0},{frame:5,value:80}]}},
    {...doc.layers[0],id:"over",z:2,mask,fill:"lime"}
  ];
  const result=await renderComposition(doc,{renderMode:"native",hybridStatic:true,preset:"test",outDir:dir});
  assert.ok(result.ok,JSON.stringify(result));
  assert.deepEqual(result.native.browserLayers,["under","over"]);
  assert.equal(result.timings.browserLaunches,1);
  const bytes=execFileSync("ffmpeg",["-v","error","-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
  const channel=(f,x,c)=>bytes[((f*90+45)*160+x)*3+c];
  assert.ok(channel(0,40,2)>190 && channel(5,40,0)>90,"video moves off the lower red graphic");
  assert.ok(channel(0,120,0)>90 && channel(5,120,2)>190,"video moves over the lower red graphic");
  for(let f=0;f<6;f++) assert.ok(channel(f,80,1)>160,"top graphic covers video at frame "+f);
});

test("hybrid selection stays browser-free for native scenes, rejects custom drivers and respects cancellation",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-hybrid-native-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=fixture();
  const options={preset:"test",outDir:dir,renderMode:"native",hybridStatic:true};
  const cancelled=await renderComposition(doc,{...options,signal:AbortSignal.abort()});
  assert.equal(cancelled.ok,false);
  assert.equal(cancelled.errors[0].code,"RENDER_CANCELLED");
  const timedOut=await renderComposition(doc,{...options,nativeTimeoutMs:1});
  assert.equal(timedOut.ok,false);
  assert.equal(timedOut.errors[0].code,"RENDER_TIMEOUT");
  const custom=await renderComposition(doc,{...options,driver:{}});
  assert.equal(custom.ok,false);
  assert.equal(custom.errors[0].path,"hybridStatic");
  doc.layers.pop();
  const result=await renderComposition(doc,options);
  assert.ok(result.ok,JSON.stringify(result));
  assert.equal(result.metadata.tools.chromium.revision,"not-used");
  assert.equal(result.native.browserLayers,undefined);
});

test("hybrid captures local masked artwork once even when initially off screen and invisible",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-hybrid-motion-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=fixture();
  const layer=doc.layers[2];
  doc.layers=doc.layers.slice(1);
  Object.assign(layer,{startFrame:0,durationFrames:6,anchor:"center",position:{x:-40,y:45},
    size:{width:60,height:40},keyframes:{
      x:[{frame:0,value:-40},{frame:3,value:80},{frame:5,value:130}],
      opacity:[{frame:0,value:0},{frame:3,value:1}],
      rotation:[{frame:0,value:0},{frame:5,value:45}],
      scale:[{frame:0,value:0.6},{frame:5,value:1.2}]
    }});
  const snapshot=JSON.stringify(doc);
  const plan=planStaticHybrid(doc);
  assert.equal(plan.scene.layers[1].width,60);
  assert.equal(plan.planes[0].keyframes,undefined);
  assert.equal(plan.scene.layers[1].states.length,6);
  for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]) {
    const result=await renderComposition(doc,{preset:"test",outDir:dir,outputName:mode+".mp4",
      ...(mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",hybridStatic:true,compositor:mode})});
    assert.ok(result.ok,JSON.stringify(result.errors));
    if(mode!=="browser-overlay") {
      assert.deepEqual(result.native.browserLayers,["middle"]);
      assert.equal(result.timings.browserLaunches,1);
    }
    const pixels=execFileSync("ffmpeg",["-v","error","-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
    const red=(frame,x)=>pixels[((frame*90+45)*160+x)*3];
    assert.ok(red(0,0)<20 && red(3,80)>175 && red(5,130)>175 && red(5,80)<20,mode);
    if(mode==="browser-overlay") t.reference=pixels;
    else {
      const mae=pixels.reduce((sum,c,i)=>sum+Math.abs(c-t.reference[i]),0)/pixels.length;
      assert.ok(mae<3,mode+" mean absolute error "+mae);
    }
  }
  assert.equal(JSON.stringify(doc),snapshot);
});

test("hybrid text opacity is applied after capture, including an invisible first key",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-hybrid-text-fade-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=fixture();
  doc.layers=[{id:"heading",type:"text",text:"A",startFrame:0,durationFrames:6,
    position:{x:10,y:10},size:{width:100,height:64},style:{fontSize:48,color:"#ffffff"},
    mask:{source:{kind:"procedural",type:"radialGradient",seed:3}},
    keyframes:{opacity:[{frame:0,value:0},{frame:5,value:1}]}}];
  const plan=planStaticHybrid(doc);
  assert.equal(plan.planes[0].keyframes,undefined);
  assert.equal(plan.scene.layers[0].states[5].opacity,1);
  const result=await renderComposition(doc,{renderMode:"native",hybridStatic:true,preset:"test",outDir:dir});
  assert.ok(result.ok,JSON.stringify(result.errors));
  const pixels=execFileSync("ffmpeg",["-v","error","-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
  const sums=Array.from({length:6},(_,i)=>pixels.subarray(i*43200,(i+1)*43200).reduce((sum,c)=>sum+c,0));
  assert.ok(sums.every((value,i)=>!i||value>sums[i-1]),JSON.stringify(sums));
});
