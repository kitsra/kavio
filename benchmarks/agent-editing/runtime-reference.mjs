// Independent decoder for the three source excerpts in the 25 fps pilot.
// Use presentation timestamps, never a nominal source rate or the renderer.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const fps=25, pixels=32*18, stereoBytes=4, perFrame=48000/fps*stereoBytes;
function decode(input,output,info=false) {
  const result=spawnSync("ffmpeg",["-nostdin","-hide_banner","-nostats","-v",info?"info":"error",
    "-xerror",...input,...output,"-"],{timeout:120000,maxBuffer:8*1024*1024});
  // Diagnostic stderr can contain private paths and container metadata.
  if(result.status!==0) throw new Error("Reference decode failed");
  return result;
}

export function samplePictures(raw,log,firstFrame) {
  const clock=/config in time_base:\s*(\d+)\/(\d+)/.exec(log);
  assert.ok(clock && Number(clock[1])>0 && Number(clock[2])>0,"Missing source clock");
  const rows=[...log.matchAll(/showinfo[^\n]*?\bn:\s*(\d+)\s+pts:\s*(-?\d+)\s/g)];
  assert.ok(rows.length && rows.length*pixels===raw.length,"Missing decoded timestamps");
  const pts=rows.map((row,i)=>{
    assert.equal(Number(row[1]),i);
    if(i) assert.ok(BigInt(row[2])>=BigInt(rows[i-1][2]),"Nonmonotonic source timestamps");
    return BigInt(row[2])*BigInt(clock[1])*BigInt(fps);
  });
  const result=Buffer.alloc(fps*pixels);
  let frame=-1;
  for(let i=0;i<fps;i++) {
    const tick=BigInt(firstFrame+i)*BigInt(clock[2]);
    while(frame+1<pts.length && pts[frame+1]<=tick) frame++;
    assert.ok(frame>=0,"No source picture at requested time");
    raw.copy(result,i*pixels,frame*pixels,(frame+1)*pixels);
  }
  return result;
}

const pcm=["-map","0:a:0","-vn","-ac","2","-ar","48000","-f","s16le"];
export function pilotReferences(path,starts,hasAudio) {
  return starts.map(start=>{
    const first=Math.round(start*fps);
    const seek=Math.max(0,Math.floor(start)-1);
    const input=["-ss",String(seek),"-t","4","-i",path];
    const {stdout,stderr}=decode(["-copyts","-start_at_zero",...input],
      ["-map","0:v:0","-vf","scale=32:18:flags=area,format=gray,showinfo",
        "-fps_mode","passthrough","-f","rawvideo"],true);
    const video=samplePictures(stdout,stderr.toString(),first);
    // Decode from the earlier seek, then cut on the sample clock. A short
    // audio track contributes silence for the remainder of the excerpt.
    const audio=Buffer.alloc(fps*perFrame);
    if (hasAudio) {
      const samples=decode(input,["-af","aresample=48000:async=1:first_pts=0",...pcm]).stdout;
      const offset=(first-seek*fps)*perFrame;
      if (offset<samples.length) samples.copy(audio,0,offset,offset+audio.length);
    }
    return {video,audio};
  });
}

export function checkPilot(references,video,output,revision) {
  const trim=revision?5:0;
  const expected=field=>Buffer.concat(references.map((r,i)=>
    r[field].subarray(i===1 ? trim*(field==="video"?pixels:perFrame) : 0)));
  const images=expected("video");
  assert.equal(video.length,images.length);
  let max=0;
  for(let offset=0;offset<images.length;offset+=pixels) {
    let total=0;
    for(let i=offset;i<offset+pixels;i++) total+=Math.abs(images[i]-video[i]);
    max=Math.max(max,total/pixels);
    assert.ok(total/pixels<2.5,"Source picture mismatch at output frame "+offset/pixels);
  }
  const audio=expected("audio");
  const actual=decode(["-i",output],pcm).stdout;
  assert.ok(actual.length>=audio.length && actual.length-audio.length<=1024*stereoBytes,
    "Unexpected decoded audio duration");
  // Compare channel energy at 20 ms intervals, allowing for AAC quantization
  // and a small noise floor. A collapsed stereo mix must not pass as mono.
  const channels=[];
  for(let channel=0;channel<2;channel++) {
    let error=0,energy=0,waveform=0,windows=0;
    for(let offset=0;offset<audio.length;offset+=960*stereoBytes) {
      let a=0,b=0;
      for(let j=offset+channel*2;j<offset+960*stereoBytes;j+=stereoBytes) {
        const source=audio.readInt16LE(j),sample=actual.readInt16LE(j);
        a+=source**2;
        b+=sample**2;
        waveform+=(source-sample)**2;
      }
      error+=(Math.sqrt(a)-Math.sqrt(b))**2;
      energy+=a;
      windows++;
    }
    const rms=Math.sqrt(error/(windows*960));
    const relative=energy ? Math.sqrt(error/energy) : null;
    const waveformRms=Math.sqrt(waveform/(windows*960));
    const relativeWaveform=energy ? Math.sqrt(waveform/energy) : null;
    assert.ok(rms<=16 || (relative!==null && relative<0.15),"Source audio envelope mismatch on channel "+channel);
    assert.ok(waveformRms<=32 || (relativeWaveform!==null && relativeWaveform<0.35),
      "Source audio waveform mismatch on channel "+channel);
    channels.push({windows,rmsError:rms,relativeError:relative,waveformRms,relativeWaveform});
  }
  return {frames:images.length/pixels,maxFrameMeanLumaError:max,channels};
}
