import test from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdtemp,rm} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {captionWordGaps} from "@kitsra/kavio-core";
import {compileNativeScene,renderComposition} from "../dist/index.js";

const arial="/System/Library/Fonts/Supplemental/Arial.ttf";
const size={width:480,height:160};
function fixture(text,words,direction="ltr",font="Arial",src=arial) {
  const cue={text,startFrame:0,endFrame:4,words:words.map((text,i)=>({text,startFrame:i*2,endFrame:i*2+1}))};
  return {version:"0.1",composition:{...size,durationFrames:4,fps:30,background:"#000000"},
    assets:{face:{type:"font",family:font,src}},
    layers:[{id:"words",type:"caption",startFrame:0,durationFrames:4,size,position:{x:0,y:0},
      style:{fontFamily:font,fontSize:42,lineHeight:1.35,color:"#ffffff",align:"center",direction,
        highlight:{mode:"word",color:"#00ff00"}},
      source:{kind:"inline",cues:[cue]}}],
    exports:[{name:"still",format:"png",...size,frame:0}]};
}

test("word spans retain original punctuation, script spacing, breaks and UTF-8 boundaries",()=>{
  for(const [text,words,gaps] of [
    ["「東京へ。」",["東京","へ"],["「","","。」"]],
    ["你好，世界！",["你好","世界"],["","，","！"]],
    ["שָׁלוֹם,\nעוֹלָם!",["שָׁלוֹם","עוֹלָם"],["",",\n","!"]],
    ["مَرْحَبًا، بالعالم!",["مَرْحَبًا","بالعالم"],["","، ","!"]],
    ["«café»\u00a0—\u00a0café…",["café","café"],["«","»\u00a0—\u00a0","…"]],
    ["\u2067אב\u2069  42",["אב","42"],["\u2067","\u2069  ",""]]
  ]){
    const doc=fixture(text,words);
    assert.deepEqual(captionWordGaps(text,doc.layers[0].source.cues[0].words),gaps);
    const samples=compileNativeScene(doc).layers[0].content.captions;
    assert.deepEqual(samples.map(s=>s.text),Array(4).fill(text));
    let offset=0;
    for(const [i,word] of words.entries()){
      offset+=Buffer.byteLength(gaps[i]);
      const end=offset+Buffer.byteLength(word);
      assert.deepEqual(samples[i*2].highlights,[[offset,end]]);
      assert.deepEqual(samples[i*2+1].highlights,[]);
      offset=end;
    }
  }
  for(const text of ["old transcript","one two three","two one",""]){
    const samples=compileNativeScene(fixture(text,["one","two"])).layers[0].content.captions;
    assert.equal(samples[0].text,"one two");
  }
});

for (const [label,text,words] of [
  ["Hebrew","שָׁלוֹם, עוֹלָם!",["שָׁלוֹם","עוֹלָם"]],
  ["Arabic","مَرْحَبًا، بالعالم!",["مَرْحَبًا","بالعالم"]]
]) test(label+" word highlights move right to left with a neutral frame between them",async t=>{
  if(!existsSync(arial)) return t.skip("Requires the declared local Arial face");
  const dir=await mkdtemp(join(tmpdir(),"kavio-karaoke-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=fixture(text,words,"rtl");
  for (const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]) {
    const centers=[];
    for(const frame of [0,1,2]){
      doc.exports[0].frame=frame;
      const result=await renderComposition(doc,{outDir:dir,outputName:mode+frame+".png",preset:"still",
        ...(mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode})});
      assert.ok(result.ok,JSON.stringify(result.errors));
      const rgb=execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error","-i",result.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-"]);
      let sum=0,count=0;
      for(let i=0;i<rgb.length;i+=3) if(rgb[i+1]-rgb[i]>100){sum+=i/3%size.width;count++;}
      if(frame===1)assert.equal(count,0,mode+" gap");
      else {assert.ok(count>60,mode+" missing green at "+frame);centers.push(sum/count);}
    }
    assert.ok(centers[0]-centers[1]>40,mode+" active positions "+centers.join(","));
  }
});

test("Japanese cues preserve authored spacing and line breaks in native and browser pixels",async t=>{
  const src="/System/Library/Fonts/Supplemental/Arial Unicode.ttf";
  if(!existsSync(src)) return t.skip("Requires the declared local Arial Unicode MS face");
  const dir=await mkdtemp(join(tmpdir(),"kavio-japanese-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=fixture("「東京へ。」\n日本語",["東京","へ","日本語"],"ltr","Arial Unicode MS",src);
  const cue=doc.layers[0].source.cues[0];
  cue.endFrame=doc.composition.durationFrames=doc.layers[0].durationFrames=6;
  const render=async (mode,frame,highlight)=>{
    doc.layers[0].style.highlight.mode=highlight;
    doc.exports[0].frame=frame;
    const result=await renderComposition(doc,{outDir:dir,outputName:mode+frame+highlight+".png",preset:"still",
      ...(mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode})});
    assert.ok(result.ok,JSON.stringify(result.errors));
    return execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error","-i",result.outputPath,
      "-pix_fmt","rgb24","-f","rawvideo","-"]);
  };
  for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]){
    // During a timing gap the complete printed cue must match untimed text.
    const gap=await render(mode,1,"word");
    const plain=await render(mode,1,"none");
    assert.ok(gap.equals(plain),mode+" moved punctuation or inserted spaces");
    const active=await render(mode,4,"word");
    let green=0, minY=size.height;
    for(let i=0;i<active.length;i+=3) if(active[i+1]-active[i]>100){
      green++;minY=Math.min(minY,Math.floor(i/3/size.width));
    }
    assert.ok(green>100 && minY>45,mode+" did not highlight the second line");
  }
});
