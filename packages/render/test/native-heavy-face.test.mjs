import test from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdtemp,rm} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {renderComposition} from "../dist/index.js";

// Use an explicitly declared existing face. No font bytes are distributed.
const src="/System/Library/Fonts/Supplemental/Arial Black.ttf";
const nativeBinary=process.env.KAVIO_NATIVE_BINARY ??
  fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
test("a local 900-weight face paints titles and timed captions and rejects a false 800 descriptor",
  {skip:!existsSync(src)||!existsSync(nativeBinary)},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-heavy-face-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const style={fontFamily:"Arial Black",fontSize:32,fontWeight:900,color:"#ffffff"};
  const common={startFrame:0,durationFrames:1,size:{width:256,height:64},style};
  const doc={version:"0.1",composition:{width:256,height:128,fps:30,durationFrames:1,background:"#000"},
    assets:{black:{type:"font",src,family:style.fontFamily,weight:900}},
    layers:[{...common,type:"text",id:"title",z:2,text:"Title",position:{x:0,y:0}},
      {...common,type:"caption",id:"words",position:{x:0,y:64},
        source:{kind:"inline",cues:[{startFrame:0,endFrame:1,text:"Words"}]}}],
    exports:[{name:"sample",format:"png",width:256,height:128,frame:0}]};
  const render=()=>renderComposition(doc,{renderMode:"native",nativeBinary,
    outDir:dir,outputName:style.fontWeight+".png",preset:"sample"});
  const result=await render();
  assert.ok(result.ok,JSON.stringify(result.errors));
  const pixels=execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error","-i",result.outputPath,
    "-f","rawvideo","-pix_fmt","gray","-"]);
  assert.equal(pixels.length,256*128);
  for(const row of [0,64]){
    const ink=pixels.subarray(256*row,256*(row+64)).filter(x=>x>200).length;
    assert.ok(ink>200,`only ${ink} ink pixels at row ${row}`);
  }
  doc.assets.black.weight=style.fontWeight=800;
  const rejected=await render();
  assert.equal(rejected.ok,false);
  assert.match(JSON.stringify(rejected.errors),/exactly match the declared face/);
  assert.equal(rejected.errors[0].code,"ASSET_UNSUPPORTED");
  // The caption is painted first after z sorting and remains input layer 1.
  assert.equal(rejected.errors[0].path,"layers.1.style.fontFamily");
  assert.match(rejected.errors[0].hint,/internal family, weight/);
  assert.equal(existsSync(join(dir,"800.png")),false);
});
