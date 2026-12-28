import { planAudioMix, renderFfmpegArgs } from "../../packages/ffmpeg/dist/index.js";
import { backendTest } from "./backend.mjs";
import { execFileSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { convert } from "./migrate.mjs";
import { renderComposition } from "../../packages/render/dist/index.js";
import { ff, fixtures, verify } from "../../benchmarks/agent-editing/cuts.mjs";

test("decoded frames and audio survive candidate conversion on each selected backend",
  {skip:process.env.KAVIO_MIGRATION_E2E !== "1"}, async t=>{
    const dir = mkdtempSync(join(tmpdir(),"kavio-migration-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    fixtures(dir);
    const src = join(dir,"clip.webm");
    ff("-i",join(dir,"1.mp4"),"-c:v","libvpx-vp9","-deadline","realtime","-c:a","libopus",src);
    // WebM quantizes 24 fps timestamps to milliseconds. The frame at 292 ms
    // is still in the future at tick 7/24. Use input PTS, not packet ordinal.
    const pts = JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0",
      "-show_entries","frame=pts_time","-of","json",src])).frames.map(f=>Number(f.pts_time));
    assert.equal(pts.length,48);
    const expected = Array.from({length:24},(_,i)=>[1,pts.findLastIndex(time=>time <= (i+6)/24),1]);
    const size = {width:320,height:180};
    const timing = {startFrame:0,durationFrames:24};
    const original = {version:"0.1",composition:{...size,fps:24,durationFrames:24,background:"#000000"},
      assets:{clip:{type:"video",src},audio:{type:"audio",src},cue:{type:"audio",src:join(dir,"2.mp4")}},
      layers:[{id:"take",type:"video",asset:"clip",...timing,offsetFrames:6,fit:"fill",
        position:{x:160,y:90},anchor:"center",size}],
      audio:[{id:"sound",asset:"audio",role:"source",...timing,offsetFrames:6},
        {id:"cue",asset:"cue",role:"sfx",startFrame:6,durationFrames:12,offsetFrames:3,volume:0.25,pan:1,
        volumeEnvelope:[{frame:0,value:1},{frame:3,value:1},{frame:9,value:0},{frame:12,value:0}]}],
      exports:[{name:"test",format:"mp4",...size}]};
    const candidate = convert(original,"1.0-rc.9");
    const restored = convert(JSON.parse(JSON.stringify(candidate.document)),"0.1").document;
    const modes = [{renderMode:"ffmpeg-direct"},{renderMode:"browser-overlay"},
      {renderMode:"native",compositor:"cpu"}];
    if (process.platform === "darwin") modes.push({renderMode:"native",compositor:"metal"});
    for (const options of modes) await backendTest(t,options,options.compositor ?? options.renderMode,async()=>{
      const hashes = [];
      for (const [i,doc] of [original,restored].entries()) {
        const result = await renderComposition(doc,{...options,preset:"test",outDir:dir,
          outputName:(options.compositor ?? options.renderMode)+i+".mp4"});
        assert.ok(result.ok,JSON.stringify(result.errors));
        assert.equal(result.timings.renderMode,options.renderMode);
        if (options.compositor) assert.equal(result.native.compositor,options.compositor);
        assert.equal(verify(result.outputPath,expected,true),24);
        verifyCue(result.outputPath);
        hashes.push(ff("-i",result.outputPath,"-map","0:v","-map","0:a","-f","streamhash","-hash","sha256","-").toString());
      }
      assert.equal(hashes[0],hashes[1]);
    });
  });

// The second tone starts at frame six and ramps to silence over six frames.
// Probe a 25 ms window inside each frame, avoiding AAC splice transients.
function verifyCue(file) {
  const pcm = ff("-i",file,"-ac","2","-ar","48000","-f","f32le","-");
  const levels=[];
  for (let frame=0;frame<24;frame++) {
    let re=0, im=0, leftRe=0, leftIm=0;
    for (let i=400;i<1600;i++) {
      const offset=(frame*2000+i)*8;
      const sample=pcm.readFloatLE(offset+4), left=pcm.readFloatLE(offset);
      const phase=2*Math.PI*1440*i/48000;
      re+=sample*Math.cos(phase);
      im+=sample*Math.sin(phase);
      leftRe+=left*Math.cos(phase);
      leftIm+=left*Math.sin(phase);
    }
    const magnitude=Math.hypot(re,im)/1200;
    assert.ok(Math.hypot(leftRe,leftIm)/1200<0.001,"Cue leaked into left channel at "+frame);
    levels.push(magnitude);
  }
  const full=(levels[6]+levels[7]+levels[8])/3;
  assert.ok(full>0.004,"missing cue");
  for (const [frame,magnitude] of levels.entries()) {
    const expected=frame<6 ? 0 : Math.max(0,Math.min(1,(15-frame-0.5)/6));
    assert.ok(Math.abs(magnitude/full-expected)<0.08,
      "unexpected relative gain "+magnitude/full+" at frame "+frame+" expected "+expected);
  }
}

// Two authored stereo stems, each with a distinct tone. A mixer that
// normalizes the bed when the cue arrives changes its absolute level.
function checkAuthoredLevels(pcm,lossless=false) {
  for (let frame=0;frame<24;frame++) for (const channel of [0,1]) {
    for (const [hz,expected] of [[480,channel===0?0.08:0.04],
      [960,frame>=6 && frame<18 ? (channel===0?0.025:0.05) : 0]]) {
      let re=0, im=0;
      for (let j=400;j<1600;j++) {
        const sample=pcm.readFloatLE((frame*2000+j)*8+channel*4);
        const phase=2*Math.PI*hz*j/48000;
        re+=sample*Math.cos(phase);
        im+=sample*Math.sin(phase);
      }
      const level=2*Math.hypot(re,im)/1200;
      // AAC encoder startup can alter the first tone window. Keep a tight
      // bound on inactive tones and all later windows, and check raw PCM too.
      const tolerance=lossless ? 1e-6 : frame===0 && expected>0 ? 0.005 : 0.001;
      assert.ok(Math.abs(level-expected)<tolerance,
        "frame "+frame+" channel "+channel+" at "+hz+" Hz expected "+expected+" got "+level);
    }
  }
}

test("candidate mixing preserves authored stereo amplitudes and the normalized default",
  {skip:process.env.KAVIO_MIGRATION_E2E!=="1"},async t=>{
    const dir=mkdtempSync(join(tmpdir(),"kavio-mix-mode-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const size={width:160,height:90};
    const picture=join(dir,"input.mp4");
    ff("-f","lavfi","-i","testsrc2=s=160x90:r=24:d=1","-c:v","libx264",picture);
    function tone(hz,left,right) {
      const src=join(dir,hz+".wav");
      const wave="*sin(2*PI*"+hz+"*t)";
      ff("-f","lavfi","-i","aevalsrc="+left+wave+"|"+right+wave+":s=48000:d=1","-c:a","pcm_f32le",src);
      return {type:"audio",src};
    }
    const original={version:"0.1",composition:{...size,durationFrames:24,fps:24,background:"#000000"},
      assets:{picture:{type:"video",src:picture},a:tone(480,0.16,0.08),b:tone(960,0.1,0.2)},
      layers:[{id:"shot",asset:"picture",type:"video",startFrame:0,durationFrames:24,
        fit:"fill",position:{x:80,y:45},anchor:"center",size}],
      audio:[{id:"bed",asset:"a",role:"source",startFrame:0,durationFrames:24,volume:0.5},
        {id:"cue",asset:"b",role:"sfx",startFrame:6,durationFrames:12,volume:0.25}],
      exports:[{name:"mix",format:"mp4",...size}]};
    const restored=input=>convert(JSON.parse(JSON.stringify(convert(input,"1.0-rc.9").document)),"0.1").document;
    const sum={...original,audioMix:"sum"};
    const converted=restored(sum);
    const tracks=converted.audio.map(track=>({asset:converted.assets[track.asset],track}));
    const args=renderFfmpegArgs(planAudioMix({tracks,fps:24,mixMode:converted.audioMix}));
    const raw=ff(...args,"-map","[audio_mix]","-ar","48000","-ac","2","-f","f32le","-");
    assert.equal(raw.length,48000*8);
    checkAuthoredLevels(raw,true);
    const muted=Buffer.from(raw);
    muted.fill(0,8*2000*8,9*2000*8);
    assert.throws(()=>checkAuthoredLevels(muted,true),/frame 8 channel 0/);
    const modes=[{renderMode:"ffmpeg-direct"},{renderMode:"browser-overlay"},{renderMode:"native",compositor:"cpu"}];
    if (process.platform==="darwin") modes.push({renderMode:"native",compositor:"metal"});
    for (const options of modes) await backendTest(t,options,options.compositor??options.renderMode,async()=>{
      const pcm=[];
      for (const [i,input] of [sum,restored(sum),original,restored({...original,audioMix:"normalized"})].entries()) {
        const result=await renderComposition(input,{...options,preset:"mix",outDir:dir,
          outputName:(options.compositor??options.renderMode)+"-"+i+".mp4"});
        assert.ok(result.ok,JSON.stringify(result.errors));
        assert.equal(result.timings.renderMode,options.renderMode);
        if (options.compositor) assert.equal(result.native.compositor,options.compositor);
        const decoded=ff("-i",result.outputPath,"-map","0:a:0","-ar","48000","-ac","2","-f","f32le","-");
        assert.ok(decoded.length>=48000*8);
        if (i<2) checkAuthoredLevels(decoded);
        pcm.push(decoded);
      }
      assert.ok(pcm[0].equals(pcm[1]),"authored mix changed across serialization");
      assert.ok(pcm[2].equals(pcm[3]),"default changed under explicit normalized mode");
      assert.ok(!pcm[0].equals(pcm[2]),"mix policy was ignored");
    });
  });
