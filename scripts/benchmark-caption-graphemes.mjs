// Compare native CPU caption paint on identical scene bytes, excluding encoding.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {cpus} from "node:os";
import {resolve} from "node:path";
import {compileNativeScene,streamNativeFrames} from "../packages/render/dist/index.js";
import {beginIsolationCheck} from "./benchmark-isolation.mjs";
import {fileSha256} from "./media-regression.mjs";

const font=process.env.KAVIO_CAPTION_FONT ?? "/System/Library/Fonts/Supplemental/Arial.ttf";
const family=process.env.KAVIO_CAPTION_FAMILY ?? "Arial";
assert.ok(process.env.KAVIO_REFERENCE_BINARY,"Set KAVIO_REFERENCE_BINARY to the pre-change renderer.");
const binaries={reference:resolve(process.env.KAVIO_REFERENCE_BINARY),current:resolve(process.env.KAVIO_NATIVE_BINARY ?? "native/target/release/kavio-native")};
const digest=async()=>Object.fromEntries(await Promise.all(Object.entries({...binaries,font}).map(async ([name,path])=>[name,await fileSha256(path)])));
const inputs=await digest();
const width=640,height=144,fps=30,durationFrames=180;
const cues=Array.from({length:30},(_,i)=>{
  const startFrame=i*6;
  const tokens=i%2?["שָׁלוֹם","עוֹלָם"]:["مَرْحَبًا","بالعالم"];
  return {startFrame,endFrame:startFrame+6,text:tokens.join(i%2?", ":"، ")+"!",
    words:tokens.map((text,j)=>({text,startFrame:startFrame+3*j,endFrame:startFrame+3*j+3}))};
});
const scene=compileNativeScene({version:"0.1",composition:{width,height,fps,durationFrames,background:"#000"},
  assets:{local:{type:"font",family,src:font}},layers:[{type:"caption",id:"words",size:{width,height},position:{x:0,y:0},
    startFrame:0,durationFrames,source:{kind:"inline",cues},style:{fontFamily:family,fontSize:48,direction:"rtl",align:"center",
    color:"#fff",highlight:{mode:"word",color:"#fd0"}}}],exports:[{name:"clip",format:"mp4",width,height,fps}]});
const median=values=>values.toSorted((a,b)=>a-b)[Math.floor(values.length/2)];
const rows=[],excluded=[];
for(let pass=0;pass<=5;pass++){
  for(const name of pass%2?["reference","current"]:["current","reference"]){
    for(;;){
      const end=await beginIsolationCheck();
      const hash=createHash("sha256");
      let bytes=0;
      const start=performance.now();
      const {native}=await streamNativeFrames({binary:binaries[name],scene,compositor:"cpu",onChunk:async chunk=>{bytes+=chunk.byteLength;hash.update(chunk);}});
      const ms=performance.now()-start;
      const overlap=end();
      if(overlap.length){
        excluded.push({pass,name,overlap});
        assert.ok(excluded.length<10,"No isolated sample window");
        continue;
      }
      assert.equal(bytes,width*height*durationFrames*3);
      assert.ok(native.firstFrameMs>0);
      const rgb=hash.digest("hex");
      if(rows.length)assert.equal(rgb,rows[0].rgb,"Caption RGB changed");
      rows.push({pass,warmup:pass===0,name,ms,rgb,firstFrameMs:native.firstFrameMs,composites:native.composites});
      break;
    }
  }
}
assert.deepEqual(await digest(),inputs);
const summary={};
for(const name of Object.keys(binaries)){
  const measured=rows.filter(r=>!r.warmup && r.name===name);
  const values=measured.map(r=>r.ms);
  const ms=median(values);
  summary[name]={medianMs:ms,medianFirstFrameMs:median(measured.map(r=>r.firstFrameMs)),madMs:median(values.map(v=>Math.abs(v-ms))),fps:durationFrames*1000/ms};
}
const changePercent=100*(summary.current.medianMs/summary.reference.medianMs-1);
console.log(JSON.stringify({cpu:cpus()[0].model,width,height,fps,durationFrames,family,inputs,summary,changePercent,rows,excluded},null,2));
