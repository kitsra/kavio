import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {renderComposition} from "../dist/index.js";

const ff=(...args)=>execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-nostdin","-v","error",...args]);
const hardware=process.platform==="darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E==="1";

for (const compositor of ["cpu","metal"]) {
  test(`VideoToolbox ${compositor} fits four independently timed videos and exposes lower layers through padding`,
    {skip:!hardware},async t=>{
    const dir=await mkdtemp(join(tmpdir(),"kavio-fit-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,"wide.mp4");
    // Three 64-pixel stripes. The middle one changes from green to white.
    ff("-f","lavfi","-i","color=c=red:s=192x64:r=30,drawbox=x=64:w=64:h=64:c=lime:t=fill,"+
      "drawbox=x=128:w=64:h=64:c=blue:t=fill,drawbox=x=64:w=64:h=64:c=white:t=fill:enable='gte(n,3)'",
      "-frames:v","9","-c:v","libx264","-bf","0","-crf","10",path);
    const size={width:384,height:112};
    const fits=["cover","fill","contain","none"];
    const doc={version:"0.1",composition:{...size,fps:30,durationFrames:6,background:"#000"},
      assets:{wide:{type:"video",src:path}},
      layers:[{id:"under",type:"shape",shape:"rect",size,position:{x:0,y:0},fill:"#ffff00",startFrame:0,durationFrames:6},
        ...fits.map((fit,i)=>({id:fit,type:"video",asset:"wide",fit,position:{x:i*96,y:0},size:{width:96,height:96},
          startFrame:0,durationFrames:6,offsetFrames:i,playbackRate:i===0?0:1,
          ...(i===2?{effects:[{type:"blur",radius:1}]}:{}),
          ...(i===3?{keyframes:{y:[{frame:0,value:0},{frame:5,value:16}]}}:{})}))],
      exports:[{name:"sample",format:"mp4",...size}]};
    const result=await renderComposition(doc,{renderMode:"native",decoder:"videotoolbox",compositor,
      encoder:compositor==="metal"?"videotoolbox":"software",preset:"sample",outDir:dir});
    assert.ok(result.ok,JSON.stringify(result.errors));
    assert.equal(result.native.videoDecoder,"videotoolbox");
    assert.equal(result.native.compositor,compositor);
    assert.equal(result.native.fallbackReason,undefined);
    if(compositor==="metal") assert.equal(result.native.zeroCopyVideo,true);
    const rgb=ff("-i",result.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-");
    assert.equal(rgb.length,384*112*6*3);
    const red=[255,0,0],green=[0,255,0],blue=[0,0,255],white=[255,255,255],yellow=[255,255,0];
    for(let frame=0;frame<6;frame++) {
      const check=(i,x,y,want)=>{
        const offset=((frame*112+y)*384+i*96+x)*3;
        const got=[...rgb.subarray(offset,offset+3)];
        assert.ok(got.every((v,c)=>Math.abs(v-want[c])<32),JSON.stringify({frame,fit:fits[i],x,y,want,got}));
      };
      for(let i=0;i<4;i++) {
        const y=48+(i===3?Math.round(frame*16/5):0);
        check(i,40,y,i===0||frame+i<3?green:white);
        check(i,8,y,i===0?green:red);
        check(i,87,y,i===0?green:blue);
        check(i,40,6,i===0?green:i===1?(frame<2?green:white):yellow);
      }
      check(2,40,22,yellow);
      if(frame===0 || frame===5) check(3,40,22,frame===0?white:yellow);
    }
  });
}
