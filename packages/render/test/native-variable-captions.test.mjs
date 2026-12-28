import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {compileNativeScene, getNativeRenderSupport, renderComposition} from "../dist/index.js";

const nativeBinary=process.env.KAVIO_NATIVE_BINARY
  ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
const width=400, height=200;

function variableCaptionDocument(safeArea) {
  return {
    version:"0.1",
    composition:{width,height,fps:30,durationFrames:6,background:"#000"},
    assets:{},
    layers:[{
      id:"caption",
      type:"caption",
      safeArea,
      startFrame:0,
      durationFrames:6,
      source:{kind:"inline",cues:[
        {startFrame:0,endFrame:2,text:"ONE LINE"},
        // The deliberately inactive frame verifies that a background is not
        // retained between inline cue windows.
        {startFrame:3,endFrame:6,text:"TWO\nLINES"}
      ]},
      style:{
        fontFamily:"Inter",
        fontSize:16,
        lineHeight:1.25,
        padding:4,
        wrap:false,
        align:"center",
        color:"#fff",
        background:"#d00000"
      }
    }],
    exports:[{name:"poster",format:"png",width,height,frame:0}]
  };
}

async function renderPixels(doc,frame,mode,dir) {
  doc.exports[0].frame=frame;
  const native=mode!=="browser-overlay";
  const result=await renderComposition(doc,{
    preset:"poster",
    renderMode:native?"native":mode,
    ...(native?{compositor:mode,nativeBinary}:{}),
    outDir:dir,
    outputName:`${mode}-${frame}.png`
  });
  assert.equal(result.ok,true,JSON.stringify(result.errors));
  const pixels=execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",[
    "-v","error","-i",result.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-"
  ]);
  assert.equal(pixels.length,width*height*3);
  return pixels;
}

function redBackgroundBounds(pixels) {
  let left=width, top=height, right=-1, bottom=-1;
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const offset=(y*width+x)*3;
    const red=pixels[offset], green=pixels[offset+1], blue=pixels[offset+2];
    // Text is white, so this recognizes only the deliberately saturated
    // caption background rather than glyph antialiasing.
    if(red<150 || red<green*1.5 || red<blue*1.5) continue;
    left=Math.min(left,x);
    top=Math.min(top,y);
    right=Math.max(right,x);
    bottom=Math.max(bottom,y);
  }
  return right<left?null:{left,top,right,bottom,width:right-left+1,height:bottom-top+1};
}

function assertSameBounds(actual,expected,label) {
  assert.ok(actual,`${label}: expected a painted caption background`);
  for(const key of ["left","top","right","bottom"])
    assert.ok(Math.abs(actual[key]-expected[key])<=1,
      `${label}: ${key} ${actual[key]} differs from browser ${expected[key]}`);
}

for(const safeArea of ["bottom","center"]) {
  test(`variable no-wrap inline captions match browser bounds through a gap (${safeArea})`,async t=>{
    const doc=variableCaptionDocument(safeArea);
    const dir=await mkdtemp(join(tmpdir(),"kavio-variable-captions-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    // Capture the browser first. This intentionally establishes the observed
    // browser gap semantics before the native assertions below.
    const browser={};
    for(const frame of [0,2,3])
      browser[frame]=redBackgroundBounds(await renderPixels(doc,frame,"browser-overlay",dir));

    assert.ok(browser[0],"browser paints the one-line background");
    // Browser keeps the horizontal background box and its top/bottom padding
    // while no cue is active. The native renderer must reproduce that 8 px
    // residual padded strip rather than treating the gap as fully transparent.
    assert.ok(browser[2],"browser retains the padded caption background in an inline-cue gap");
    assert.equal(browser[2].height,8,"gap retains only the two 4 px padding bands");
    assert.ok(browser[3],"browser paints the two-line background");
    assert.equal(browser[0].height,28,"one no-wrap line has an integer 28 px box");
    assert.equal(browser[3].height,48,"two explicit no-wrap lines have an integer 48 px box");
    const expected=safeArea==="bottom"
      ? {single:{left:28,top:156,right:371,bottom:183},gap:{left:28,top:176,right:371,bottom:183},double:{left:28,top:136,right:371,bottom:183}}
      : {single:{left:28,top:86,right:371,bottom:113},gap:{left:28,top:96,right:371,bottom:103},double:{left:28,top:76,right:371,bottom:123}};
    for(const [name,bounds] of [["single",browser[0]],["gap",browser[2]],["double",browser[3]]])
      assert.deepEqual(Object.fromEntries(["left","top","right","bottom"].map(key=>[key,bounds[key]])),expected[name],
        `browser ${safeArea} ${name} caption bounds`);
    assert.equal(browser[0].width,browser[3].width,"variable height does not change inferred width");
    assert.equal(browser[2].width,browser[0].width,"gap retains the inferred caption width");
    if(safeArea==="bottom") {
      assert.equal(browser[0].bottom,browser[3].bottom,"bottom anchor remains fixed as height changes");
      assert.equal(browser[2].bottom,browser[0].bottom,"bottom gap padding remains anchored");
    } else {
      assert.equal(browser[0].top+browser[0].height/2,browser[3].top+browser[3].height/2,
        "center anchor remains fixed as height changes");
      assert.equal(browser[2].top+browser[2].height/2,browser[0].top+browser[0].height/2,
        "center gap padding remains anchored");
    }

    if(!existsSync(nativeBinary)) return t.skip("Build Rust first; browser reference was checked");
    const nativePlan=compileNativeScene(doc).layers[0];
    assert.equal(getNativeRenderSupport(doc).ok,true,"variable inline captions must remain native-renderable");
    assert.ok(nativePlan.content.captions.some(sample=>sample.frame===0),"single-line cue is planned");
    assert.ok(nativePlan.content.captions.some(sample=>sample.frame===3),"two-line cue is planned");

    for(const mode of ["cpu",...(process.platform==="darwin"?["metal"]:[])]) {
      for(const frame of [0,2,3]) {
        const bounds=redBackgroundBounds(await renderPixels(doc,frame,mode,dir));
        assertSameBounds(bounds,browser[frame],`${mode} frame ${frame}`);
      }
    }
  });
}
