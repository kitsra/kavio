// End-to-end flash/tone alignment across two nonzero trims. Everything is
// generated locally. Checks physical decoded events as well as frame counts.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdir,stat,writeFile} from "node:fs/promises";
import {cpus} from "node:os";
import {join,resolve} from "node:path";
import {renderComposition} from "../packages/render/dist/index.js";
const dir = resolve(process.env.KAVIO_BENCHMARK_OUT ?? ".cache/sync-benchmark");
await mkdir(dir,{recursive:true});
const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
const run = (...args) => execFileSync(ffmpeg,["-nostdin","-v","error",...args],{maxBuffer:4*1024*1024});
const encoder = process.platform === "darwin" ? "videotoolbox" : "software";
const rows = [], summary = [];
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
for (const fps of [24,30,60]) {
  const width=1280,height=720, sampleRate=48000, samplesPerFrame=sampleRate/fps;
  const src=join(dir,fps+"-flash.mp4"),audio=join(dir,fps+"-pulse.wav");
  const period=fps/2;
  run("-f","lavfi","-i",`color=black:s=${width}x${height}:r=${fps}:d=2`,
    "-vf",`drawbox=color=white:t=fill:enable='eq(mod(n,${period}),0)'`,
    "-c:v","libx264","-bf","0","-threads","2","-y",src);
  run("-f","lavfi","-i","aevalsrc='if(lt(mod(n,24000),480),0.6*sin(2*PI*1000*n/48000),0)':s=48000:d=2",
    "-c:a","pcm_s16le","-y",audio);
  const cuts=[{startFrame:0,offsetFrames:3,durationFrames:fps+2},
    {startFrame:fps+2,offsetFrames:5,durationFrames:fps}];
  const durationFrames=2*fps+2;
  const expected=cuts.flatMap(cut=>Array.from({length:cut.durationFrames},(_,i)=>i)
    .filter(i=>(cut.offsetFrames+i)%period===0).map(i=>cut.startFrame+i));
  const document={version:"0.1",composition:{width,height,fps,durationFrames,background:"#000000"},
    assets:{flash:{type:"video",src},pulse:{type:"audio",src:audio}},
    layers:cuts.map((cut,i)=>({...cut,id:"v"+i,type:"video",asset:"flash",fit:"fill",position:{x:0,y:0},size:{width,height}})),
    audio:cuts.map((cut,i)=>({...cut,id:"a"+i,asset:"pulse"})),
    exports:[{name:"sync",format:"mp4",width,height,codec:"h264",bitrate:"8M"}]};
  await writeFile(join(dir,fps+".json"),JSON.stringify(document,null,2));
  for (let round=0;round<=3;round++) {
    const start=performance.now();
    const result=await renderComposition(document,{renderMode:"native",preset:"sync",outDir:dir,encoder,outputName:fps+"-sync.mp4"});
    const seconds=(performance.now()-start)/1000;
    assert.ok(result.ok,JSON.stringify(result.errors));
    const pictures=run("-i",result.outputPath,"-map","0:v:0","-vf","scale=1:1:flags=area,format=gray","-f","rawvideo","-");
    const sound=run("-i",result.outputPath,"-map","0:a:0","-ac","1","-ar",String(sampleRate),"-f","s16le","-");
    const flashes=Array.from(pictures.keys()).filter(i=>pictures[i]>180);
    assert.equal(pictures.length,durationFrames);
    assert.deepEqual(flashes,expected);
    let peak=0;
    for(let i=0;i<sound.length;i+=2) peak=Math.max(peak,Math.abs(sound.readInt16LE(i)));
    assert.ok(peak>1000,"Missing tone signal");
    const pulses=[];
    for(let sample=0;sample<sound.length/2;sample++) {
      if(Math.abs(sound.readInt16LE(2*sample)) < peak*0.25) continue;
      pulses.push(sample);
      sample+=Math.floor(sampleRate*0.05);
    }
    assert.equal(pulses.length,flashes.length,JSON.stringify({pulses,flashes}));
    const deltasMs=pulses.map((sample,i)=>(sample-flashes[i]*samplesPerFrame)*1000/sampleRate);
    assert.ok(deltasMs.every(ms=>Math.abs(ms)<5),JSON.stringify({fps,flashes,pulses,deltasMs}));
    rows.push({fps,round,warmup:round===0,seconds,frames:pictures.length,flashes,pulses,deltasMs,
      bytes:(await stat(result.outputPath)).size,firstFrameMs:result.native.firstFrameMs,timings:result.timings});
  }
  const timed=rows.filter(row=>row.fps===fps && !row.warmup);
  const wall=median(timed.map(row=>row.seconds));
  const stats={fps,medianSeconds:wall,madSeconds:median(timed.map(row=>Math.abs(row.seconds-wall))),
    throughput:durationFrames/wall,maxAbsDeltaMs:Math.max(...timed.flatMap(row=>row.deltasMs.map(Math.abs)))};
  summary.push(stats);
  console.log(JSON.stringify(stats));
  await writeFile(join(dir,"results.json"),JSON.stringify({cpu:cpus()[0].model,encoder,summary,rows},null,2)+"\n");
}
