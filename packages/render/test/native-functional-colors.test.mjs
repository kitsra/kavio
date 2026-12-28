import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {compileNativeScene, getNativeRenderSupport, streamNativeFrames} from "../dist/index.js";

const binary=process.env.KAVIO_NATIVE_BINARY
  ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
const width=240, height=140, frames=4;

function documentWithColors(functional) {
  const color=(css,hex)=>functional?css:hex;
  return {
    version:"0.1",
    composition:{width,height,fps:30,durationFrames:frames,background:color("rgb(17, 34, 51)","#112233")},
    assets:{},
    layers:[
      {id:"shape",type:"shape",shape:"rect",fill:color("rgba(0, 255, 0, 0.5)","#00ff0080"),
        startFrame:0,durationFrames:frames,position:{x:12,y:10},anchor:"top-left",size:{width:64,height:36}},
      // Transparent is deliberately accepted only as an ordinary flat paint;
      // gradient stops retain their existing hex-only contract below.
      {id:"transparent-shape",type:"shape",shape:"rect",fill:color("transparent","#00000000"),
        startFrame:0,durationFrames:frames,position:{x:82,y:10},anchor:"top-left",size:{width:40,height:36}},
      {id:"text",type:"text",text:"Text",startFrame:0,durationFrames:frames,position:{x:8,y:50},anchor:"top-left",size:{width:224,height:28},
        style:{fontFamily:"Inter",fontSize:24,align:"left",color:color("rgb(255, 255, 255)","#ffffff"),
          background:color("transparent","#00000000"),padding:2}},
      {id:"sweep",type:"text",text:"Sweep",startFrame:0,durationFrames:frames,position:{x:8,y:80},anchor:"top-left",size:{width:224,height:28},
        style:{fontFamily:"Inter",fontSize:22,align:"left",color:color("rgb(255, 255, 255)","#ffffff")},
        textMotion:{type:"highlightSweep",split:"word",durationFrames:frames,intensity:0.5,
          color:color("rgba(255, 214, 0, 0.5)","#ffd60080")}},
      {id:"caption",type:"caption",startFrame:0,durationFrames:frames,position:{x:8,y:110},anchor:"top-left",size:{width:224,height:26},
        source:{kind:"inline",cues:[{startFrame:0,endFrame:frames,text:"Caption"}]},
        style:{fontFamily:"Inter",fontSize:16,align:"left",color:color("rgb(255, 255, 255)","#ffffff"),
          background:color("rgba(255, 0, 0, 0.5)","#ff000080"),padding:3}}
    ],
    exports:[{name:"colors",format:"png-sequence",width,height}]
  };
}

async function raw(doc,compositor) {
  const chunks=[];
  const report=await streamNativeFrames({scene:compileNativeScene(doc),binary,compositor,onChunk:async chunk=>chunks.push(chunk)});
  assert.equal(report.native.compositor,compositor);
  assert.equal(report.native.fallbackReason,undefined,`${compositor} must not claim a fallback`);
  const output=Buffer.concat(chunks);
  assert.equal(output.length,width*height*frames*3);
  return output;
}

test("functional flat colors compile to their byte-equivalent hex paints",()=>{
  const css=documentWithColors(true), hex=documentWithColors(false);
  assert.deepEqual(getNativeRenderSupport(css),{ok:true});
  assert.deepEqual(getNativeRenderSupport(hex),{ok:true});
  const cssScene=compileNativeScene(css), hexScene=compileNativeScene(hex);
  assert.deepEqual(cssScene.background,hexScene.background,"functional composition background");
  assert.deepEqual(cssScene.layers.map(layer=>layer.content),hexScene.layers.map(layer=>layer.content),
    "text, sweep, caption, and flat shape colors compile identically");
});

test("CPU and Metal paint functional CSS colors identically to equivalent hex",{skip:!existsSync(binary)},async()=>{
  const css=documentWithColors(true), hex=documentWithColors(false);
  for(const compositor of ["cpu",...(process.platform==="darwin"?["metal"]:[])]) {
    const functional=await raw(css,compositor);
    const reference=await raw(hex,compositor);
    assert.ok(functional.equals(reference),`${compositor}: functional color output differs from equivalent hex`);
  }
});

test("functional colors reject malformed values while gradient stops remain hex-only",()=>{
  for(const [name,mutate] of [
    ["background",doc=>{doc.composition.background="rgb(NaN, 34, 51)";}],
    ["shape",doc=>{doc.layers[0].fill="rgba(0%%, 255, 0, 0.5)";}],
    ["text",doc=>{doc.layers[2].style.color="rgb(255, nope, 255)";}],
    ["caption",doc=>{doc.layers[4].style.background="rgba(255, nope, 0, 0.5)";}],
    ["gradient",doc=>{doc.layers[0].gradient={kind:"linear",angle:0,stops:[{offset:0,color:"rgb(255, 0, 0)"},{offset:1,color:"#0000ff"}]};}]
  ]) {
    const doc=documentWithColors(true);
    mutate(doc);
    assert.equal(getNativeRenderSupport(doc).ok,false,`${name} must fail before native launch`);
  }
});
