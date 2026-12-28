// Alternate native compositors with software decode and a common software encoder.
import { renderComposition } from "../../packages/render/dist/index.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { cpus,tmpdir } from "node:os";
import { join,resolve,dirname } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const root = mkdtempSync(join(tmpdir(),"kavio-composite-"));
const run = (binary,args)=>execFileSync(binary,args,{encoding:"utf8",timeout:120000});
const ff = (...args)=>run("ffmpeg",["-nostdin","-v","error",...args]);
const sha = path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const binary = resolve(process.env.KAVIO_NATIVE_BINARY ?? "native/target/release/kavio-native");
const binaries = [binary,join(dirname(binary),"kavio-metal"),join(dirname(binary),"composite.metal")];
const hashes = ()=>binaries.map(sha);
const build = hashes();
const width = 1080, height = 1920, fps = 30, durationFrames = 90;
const timing = {startFrame:0,durationFrames};
const source = join(root,"original.mp4");
const cues = ["Keep the opening","Show the product","Return to speaker"].map((text,i)=>({
  text,startFrame:i*30,endFrame:i*30+30,words:text.split(" ").map((word,j)=>({
    text:word,startFrame:i*30+j*10,endFrame:i*30+j*10+10
  }))
}));
const doc = {version:"0.1",composition:{width,height,fps,durationFrames,background:"#151b24"},
  assets:{take:{type:"video",src:source},sound:{type:"audio",src:source}},
  layers:[
    {id:"main",type:"video",asset:"take",fit:"fill",size:{width,height},position:{x:540,y:960},anchor:"center",...timing},
    {id:"panel",type:"shape",shape:"rect",size:{width:980,height:160},fill:"#151b24",opacity:0.87,
      position:{x:540,y:1540},anchor:"center",...timing},
    {id:"captions",type:"caption",size:{width:900,height:120},position:{x:90,y:1480},...timing,
      source:{kind:"inline",cues},style:{fontFamily:"Inter",fontSize:58,color:"#ffffff",highlight:{mode:"word",color:"#ffdc50"}}},
    {id:"progress",type:"shape",shape:"rect",size:{width:100,height:8},position:{x:100,y:1640},anchor:"center",
      fill:"#ffdc50",keyframes:{x:[{frame:0,value:100},{frame:89,value:980}]},...timing}
  ],audio:[{id:"track",asset:"sound",...timing}],exports:[{name:"portrait",width,height,format:"mp4",codec:"h264"}]};
try {
  ff("-f","lavfi","-i","testsrc2=s=1080x1920:r=30:d=3","-f","lavfi","-i","sine=f=600:r=48000:d=3",
    "-c:v","libx264","-preset","veryfast","-pix_fmt","yuv420p","-c:a","aac",source);
  const runs = [], hashesOfAudio = new Set(), parity = [];
  for (let round=0; round<4; round++) {
    const paths = {};
    for (const compositor of round%2 ? ["metal","cpu"] : ["cpu","metal"]) {
      const start = performance.now();
      const result = await renderComposition(doc,{renderMode:"native",nativeBinary:binary,compositor,decoder:"software",
        encoder:"software",preset:"portrait",outDir:root,outputName:compositor+round+".mp4"});
      const ms = Math.round(performance.now()-start);
      assert.ok(result.ok,JSON.stringify(result.errors));
      assert.equal(result.native.compositor,compositor);
      assert.equal(result.native.fallbackReason,undefined);
      paths[compositor] = result.outputPath;
      const streams = JSON.parse(run("ffprobe",["-v","error","-count_frames","-show_streams","-of","json",result.outputPath])).streams;
      const video = streams.find(s=>s.codec_type==="video"), audio = streams.find(s=>s.codec_type==="audio");
      assert.deepEqual([video.width,video.height,+video.nb_read_frames,video.codec_name,video.r_frame_rate],
        [width,height,durationFrames,"h264","30/1"]);
      assert.ok(audio.codec_name==="aac" && Math.abs(+audio.duration-3)<1/fps);
      hashesOfAudio.add(ff("-i",result.outputPath,"-map","0:a","-f","hash","-hash","sha256","-").trim());
      runs.push({round,warmup:round===0,compositor,ms});
      console.error(round,compositor,ms);
    }
    const log = ff("-i",paths.cpu,"-i",paths.metal,"-lavfi","ssim=stats_file=-","-f","null","-");
    const scores = [...log.matchAll(/All:([.0-9]+)/g)].map(m=>Number(m[1]));
    assert.equal(scores.length,durationFrames);
    assert.ok(scores.every(score=>score>=0.99),"CPU and Metal diverged on the portrait fixture");
    parity.push({round,mean:scores.reduce((a,b)=>a+b)/scores.length,min:Math.min(...scores)});
  }
  assert.equal(hashesOfAudio.size,1);
  assert.deepEqual(hashes(),build,"Native runtime changed during measurement");
  const medianMs = Object.fromEntries(["cpu","metal"].map(mode=>[mode,runs.filter(r=>!r.warmup && r.compositor===mode)
    .map(r=>r.ms).sort((a,b)=>a-b)[1]]));
  console.log(JSON.stringify({cpu:cpus()[0].model,platform:process.platform,node:process.version,
    ffmpeg:ff("-version").split("\n")[0],nativeSha256:build[0],metalSha256:build[1],shaderSha256:build[2],
    width,height,fps,durationFrames,encoder:"software",decoder:"software",medianMs,runs,parity,
    decodedAudioSha256:[...hashesOfAudio][0]},null,2));
} finally { rmSync(root,{recursive:true,force:true}); }
