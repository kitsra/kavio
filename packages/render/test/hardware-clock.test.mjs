import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderComposition } from "../dist/index.js";

const enabled=process.platform==="darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E==="1";
const binary=process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
const ffmpeg=(...args)=>execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error",...args]);
const levels=path=>ffmpeg("-i",path,"-vf","scale=1:1","-fps_mode","passthrough","-f","rawvideo","-pix_fmt","gray","-");

for (const mode of ["shared","sync","async"]) {
  test(mode+" VideoToolbox selects active pictures at 30 fps for 24, 60 and irregular sources",{skip:!enabled},async t=>{
    const dir=await mkdtemp(join(tmpdir(),"kavio-vt-clock-"));
    const prior=process.env.KAVIO_VT_ASYNC;
    t.after(async()=>{
      if(prior===undefined) delete process.env.KAVIO_VT_ASYNC;
      else process.env.KAVIO_VT_ASYNC=prior;
      await rm(dir,{recursive:true,force:true});
    });
    process.env.KAVIO_VT_ASYNC=mode==="async"?"1":"0";
    const size={width:320,height:180};
    for (const kind of ["24","60","ntsc","delayed","vfr","reordered-vfr"]) {
      const irregular=kind.includes("vfr"),rateHz=irregular?60:kind==="ntsc"?"30000/1001":kind==="delayed"?24:kind,src=join(dir,kind+".mp4");
      // A missed sample changes the gray value by much more than encoding noise.
      ffmpeg("-f","lavfi","-i",`nullsrc=s=320x180:r=${rateHz}:d=1,geq=lum='35+mod(N*71,180)':cb=128:cr=128`,
        ...(irregular?["-vf","select='not(mod(n,7))+eq(mod(n,7),3)+eq(n,59)'"]:[]),
        "-fps_mode","passthrough","-c:v","libx264","-bf",kind==="reordered-vfr"?"3":"0",
        "-x264-params","b-adapt=0:scenecut=0","-crf","12",...(kind==="delayed"?["-output_ts_offset","0.25"]:[]),src);
      const {frames,streams:[stream]}=JSON.parse(execFileSync(process.env.KAVIO_FFPROBE_PATH??"ffprobe",[
        "-v","error","-select_streams","v:0","-show_entries","frame=pts:stream=time_base,has_b_frames","-of","json",src]));
      if(kind==="delayed") assert.ok(frames[0].pts>0);
      const [num,den]=stream.time_base.split("/").map(Number);
      const ticks=frames.map(f=>(f.pts-frames[0].pts)*num);
      if(irregular) assert.ok(new Set(ticks.slice(1).map((v,i)=>v-ticks[i])).size>1);
      assert.equal(stream.has_b_frames>0,kind==="reordered-vfr");
      const source=levels(src);
      assert.equal(source.length,ticks.length);
      const render=(name,offsetFrames,playbackRate,durationFrames,reverse=false)=>renderComposition({
        version:"0.1",composition:{...size,fps:30,durationFrames,background:"#000"},
        assets:{v:{type:"video",src}},layers:[{id:"v",type:"video",asset:"v",size,fit:"fill",
          position:{x:0,y:0},startFrame:0,durationFrames,offsetFrames,playbackRate,reverse}],
        audio:[],exports:[{name:"clip",format:"mp4",...size,fps:30}]
      },{preset:"clip",renderMode:"native",nativeBinary:binary,decoder:"videotoolbox",
        compositor:mode==="shared"?"metal":"cpu",encoder:"videotoolbox",outDir:dir,outputName:kind+"-"+name+".mp4"});
      const cases=[["full",0,1,30]];
      if(irregular) cases.push(["trim",3,1.5,15],["freeze",11,0,6],["reverse",3,1.5,15,true],["hold",4,0.5,25,true]);
      for(const [name,offset,rate,count,reverse=false] of cases) {
        const result=await render(name,offset,rate,count,reverse);
        assert.ok(result.ok,JSON.stringify(result.errors));
        assert.equal(result.native.videoDecoder,"videotoolbox");
        assert.equal(result.native.zeroCopyVideo===true,mode==="shared" && !reverse);
        assert.equal(result.native.fallbackReason,undefined);
        const output=levels(result.outputPath);
        assert.equal(output.length,count);
        for(let i=0;i<count;i++){
          const grid=offset+Math.floor((reverse?count-1-i:i)*rate);
          const active=ticks.findLastIndex(pts=>pts*30<=grid*den);
          assert.ok(Math.abs(output[i]-source[active])<=5,`${kind} ${name} frame ${i} wanted ${active} (${source[active]}), got ${output[i]}`);
        }
      }
      if(irregular) {
        const pastEnd=await render("eof",30,1,2);
        assert.equal(pastEnd.ok,false);
        assert.match(pastEnd.errors[0].message,/ended before/i);
      }
    }
  });
}

test("shared hardware uses the last sample end when the container rounds 11 frames up", {skip:!enabled}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-vt-short-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src=join(dir,"short.mp4");
  ffmpeg("-f","lavfi","-i","testsrc2=s=320x180:r=30","-frames:v","11","-c:v","libx264","-bf","0",src);
  const size={width:320,height:180};
  const render=durationFrames=>renderComposition({
    version:"0.1",composition:{...size,fps:30,durationFrames,background:"#000"},
    assets:{v:{type:"video",src}}, layers:[{id:"v",type:"video",asset:"v",size,fit:"fill",
      position:{x:0,y:0},startFrame:0,durationFrames}],audio:[],exports:[{name:"clip",format:"mp4",...size,fps:30}]
  },{preset:"clip",renderMode:"native",nativeBinary:binary,decoder:"videotoolbox",compositor:"metal",
     encoder:"videotoolbox",outDir:dir,outputName:durationFrames+".mp4"});
  const valid=await render(11);
  assert.ok(valid.ok,JSON.stringify(valid.errors));
  assert.equal(valid.native.zeroCopyVideo,true);
  assert.equal(levels(valid.outputPath).length,11);
  const invalid=await render(12);
  assert.equal(invalid.ok,false);
  assert.match(invalid.errors[0].message,/ended before/i);
});
