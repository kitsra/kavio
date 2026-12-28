// macOS only. Run after building the CLI and all three native helpers.
import assert from "node:assert/strict";
import {beginIsolationCheck} from "./benchmark-isolation.mjs";
import {fileSha256,fixtureDigest} from "./media-regression.mjs";
import {resolveNativeBinary} from "../packages/render/dist/native-stream.js";
import {cpus} from "node:os";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { renderComposition } from "../packages/render/dist/index.js";

const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
const outputCodec = process.env.KAVIO_BENCH_CODEC ?? "h264";
assert.ok(["h264","hevc"].includes(outputCodec));
const crop = process.argv.includes("--subject-crop");
const isolated = process.argv.includes("--check-isolation");
const args=process.argv.slice(2);
const paired=args.includes("--paired-async");
const pairedMetal=args.includes("--paired-metal");
assert.ok(!(paired && pairedMetal),"Choose a single paired transport");
const hevcInput=args.includes("--hevc-input");
const loopArgs=args.filter(arg=>arg.startsWith("--loop-frames="));
const loopFrames=Number(loopArgs[0]?.split("=")[1] ?? 0);
assert.ok(!loopArgs.length || (loopArgs.length===1 && Number.isSafeInteger(loopFrames) && loopFrames>0 && loopFrames<=120),
  "Choose one --loop-frames interval from 1 through 120");
const sizes=args.filter(arg=>arg.startsWith("--height="));
assert.ok(sizes.length<=1 && sizes.every(arg=>/^--height=(1080|2160)$/.test(arg)), "Select one of --height=1080 or --height=2160");
const footage=args.filter(arg=>!["--subject-crop","--check-isolation","--paired-async","--paired-metal","--hevc-input",...loopArgs,...sizes].includes(arg)).map(path=>resolve(path));
assert.ok(!sizes.length || !footage.length,"Height selection applies only to synthetic cases");
assert.ok(!hevcInput || !footage.length,"HEVC input selection applies only to synthetic cases");
if(paired || pairedMetal) {
  assert.ok(!footage.length,"Paired comparison requires generated no-reorder footage");
  assert.ok(process.env.KAVIO_REFERENCE_BINARY,"Set KAVIO_REFERENCE_BINARY to the reference build with the previous helper");
}
const dir = await mkdtemp(join(tmpdir(), "kavio-transport-"));
const modes = pairedMetal ? ["referenceMetal","zeroCopy"] : paired ? ["referenceAsync","asyncRGBA","zeroCopy"] : footage.length ? ["softwareDecode","zeroCopy"] : ["syncRGBA", "asyncRGBA", "zeroCopy"];
const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length/2)];
const generate = args => execFileSync(ffmpeg, ["-v","error", ...args]);
const reports = [];
try {
  const cases = footage.length ? footage.map(path => [3840,2160,150,path]) : [[1920,1080,90],[3840,2160,45]];
  for (const [sourceWidth, height, frames, path] of cases) {
    if(sizes.length && sizes[0]!==`--height=${height}`) continue;
    const width = crop ? height : sourceWidth;
    const source = path ?? join(dir, width+".mp4");
    const tone = join(dir, width+".wav");
    if (!path) generate(["-f","lavfi","-i",`testsrc2=s=${sourceWidth}x${height}:r=30`, "-frames:v", String(frames),
      ...(hevcInput ? ["-vf","setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709",
        "-c:v","libx265","-tag:v","hvc1","-x265-params","pools=2:frame-threads=1:log-level=error"] : ["-c:v","libx264"]),
      "-preset","veryfast","-bf","0","-pix_fmt","yuv420p",source]);
    const input = JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0",
      "-show_entries","stream=codec_name,width,height,avg_frame_rate,has_b_frames,pix_fmt,profile,color_space,color_transfer,color_primaries","-of","json",source])).streams[0];
    assert.deepEqual([input.width,input.height,input.avg_frame_rate],[sourceWidth,height,"30/1"]);
    if (hevcInput) assert.deepEqual([input.codec_name,input.profile,input.has_b_frames,input.pix_fmt,
      input.color_space,input.color_transfer,input.color_primaries],["hevc","Main",0,"yuv420p","bt709","bt709","bt709"]);
    generate(["-y","-f","lavfi","-i",`sine=frequency=440:duration=${frames/30}:sample_rate=48000`,tone]);
    const doc = {
      version:"0.1", composition:{width,height,fps:30,durationFrames:frames,background:"#102030"},
      assets:{source:{type:"video",src:source},tone:{type:"audio",src:tone}},
      layers:[
        {id:"clip",type:"video",asset:"source",fit:"fill",startFrame:0,durationFrames:frames,
          position:{x:width/2,y:height/2},size:{width,height},anchor:"center"},
        {id:"overlay",type:"shape",shape:"rect",fill:"#e05030",opacity:0.72,
          startFrame:0,durationFrames:frames,position:{x:160,y:120},size:{width:240,height:90},
          anchor:"center",keyframes:{x:[{frame:0,value:160},{frame:frames-1,value:width-160}]}}
      ],
      audio:[{id:"sound",asset:"tone",startFrame:0,durationFrames:frames}],
      exports:[{name:"clip",format:"mp4",width,height,codec:outputCodec}]
    };
    if (loopFrames) {
      assert.ok(loopFrames < frames,"Loop interval must be shorter than the export");
      Object.assign(doc.assets.source,{loop:true,trimEndFrames:loopFrames});
    }
    if (crop) Object.assign(doc.layers[0],{fit:"cover",crop:{mode:"subject",keyframes:[
      {frame:0,x:0,y:0.5,easing:"inOutCubic"},{frame:frames-1,x:1,y:0.5}
    ]}});
    const excluded=[], warmups={}, samples=[];
    const fixtureSha256=await fixtureDigest(doc);
    const binaryHashes={},helperHashes={};
    const seconds = Object.fromEntries(modes.map(m => [m,[]]));
    const paths = {};
    for (let pass=-1; pass<3; pass++) {
      for (let i=0; i<modes.length; i++) {
        const mode = modes[(i+pass+modes.length)%modes.length];
        const zero = mode === "zeroCopy" || mode === "referenceMetal";
        process.env.KAVIO_ZERO_COPY = zero ? "1" : "0";
        const asynchronous = mode==="asyncRGBA" || mode==="referenceAsync";
        process.env.KAVIO_VT_ASYNC = asynchronous ? "1" : "0";
        const binary = mode==="zeroCopy" || (paired && mode==="asyncRGBA") ? process.env.KAVIO_NATIVE_BINARY :
          process.env.KAVIO_REFERENCE_BINARY ?? process.env.KAVIO_NATIVE_BINARY;
        const nativePath=resolveNativeBinary(binary);
        const fingerprint=await fileSha256(nativePath);
        const helpers=["kavio-metal","composite.metal"];
        if(mode==="syncRGBA") helpers.push("kavio-vt-decode");
        if(asynchronous) helpers.push("kavio-vt-async");
        const identify=async()=>Object.fromEntries(await Promise.all(helpers.map(async name=>
          [name,await fileSha256(join(dirname(nativePath),name))])));
        const hashes=await identify();
        helperHashes[mode] ??= hashes;
        assert.deepEqual(hashes,helperHashes[mode],"Metal or decode helper changed between runs");
        binaryHashes[mode] ??= fingerprint;
        assert.equal(binaryHashes[mode],fingerprint,"Native build changed during transport comparison");
        const stop=isolated ? await beginIsolationCheck() : undefined;
        const start = performance.now();
        const result = await renderComposition(doc, {renderMode:"native",compositor:"metal",
          encoder:"videotoolbox",decoder:mode==="softwareDecode" ? "software" : "videotoolbox",nativeBinary:binary,preset:"clip",
          outDir:dir,outputName:`${width}-${mode}-${pass}.mp4`});
        const elapsed = (performance.now()-start)/1000;
        const interference=stop?.() ?? [];
        assert.ok(result.ok,JSON.stringify(result));
        assert.equal(result.native.transfer,"shared-video");
        assert.equal(result.native.zeroCopyVideo === true,zero);
        assert.equal(result.native.fallbackReason,undefined);
        assert.equal(await fileSha256(resolveNativeBinary(binary)),fingerprint);
        assert.deepEqual(await identify(),hashes,"Metal or decode helper changed during render");
        if (interference.length) {
          excluded.push({pass,mode,elapsed,interference});
          assert.ok(excluded.length<=10,"No isolated transport samples available");
          console.error("Retrying overlapped sample",mode,pass,interference);
          i--;
          continue;
        }
        const check=JSON.parse(execFileSync("ffprobe",["-v","error","-count_frames",
          "-show_entries","stream=codec_name,width,height,nb_read_frames,start_time,duration,bit_rate","-of","json",result.outputPath])).streams;
        const picture=check.find(s=>s.codec_name===outputCodec),sound=check.find(s=>s.codec_name==="aac");
        assert.deepEqual([picture.width,picture.height,+picture.nb_read_frames],[width,height,frames]);
        const startDeltaMs=1000*(picture.start_time-sound.start_time);
        const durationDriftMs=1000*(picture.duration-sound.duration);
        assert.ok(Math.abs(startDeltaMs)<=1000/30 && Math.abs(durationDriftMs)<=1000/30);
        samples.push({pass,mode,elapsed,throughputFps:frames/elapsed,outputBytes:(await stat(result.outputPath)).size,
          firstFrameMs:result.native.firstFrameMs||null,gpuMs:result.native.gpuMs??null,composites:result.native.composites,
          startDeltaMs,durationDriftMs,decodedFrames:+picture.nb_read_frames,bitrate:+picture.bit_rate});
        if(pass<0) warmups[mode]=elapsed;
        paths[mode] = result.outputPath;
        if (pass>=0) seconds[mode].push(+elapsed.toFixed(4));
        console.error(width,pass,mode,elapsed.toFixed(3));
      }
    }
    if (paired) {
      assert.equal(binaryHashes.referenceAsync,binaryHashes.asyncRGBA,"Paired transport needs identical Rust executables");
      for(const helper of ["kavio-metal","composite.metal"]) {
        assert.equal(helperHashes.referenceAsync[helper],helperHashes.asyncRGBA[helper],"Mismatched "+helper);
      }
      assert.notEqual(helperHashes.referenceAsync["kavio-vt-async"],helperHashes.asyncRGBA["kavio-vt-async"],
        "Expected two different async helpers");
    }
    if (pairedMetal) {
      assert.equal(binaryHashes.referenceMetal,binaryHashes.zeroCopy,"Paired transport needs identical Rust executables");
      assert.equal(helperHashes.referenceMetal["composite.metal"],helperHashes.zeroCopy["composite.metal"]);
      assert.notEqual(helperHashes.referenceMetal["kavio-metal"],helperHashes.zeroCopy["kavio-metal"],
        "Expected two different Metal helpers");
    }
    const ssim = {};
    const audio = [];
    for (const mode of modes) {
      const file = paths[mode];
      const {streams} = JSON.parse(execFileSync("ffprobe",["-v","error","-count_frames",
        "-show_entries","stream=codec_name,width,height,nb_read_frames,duration","-of","json",file]));
      const v = streams.find(s=>s.codec_name===outputCodec);
      assert.deepEqual([v.width,v.height,+v.nb_read_frames],[width,height,frames]);
      assert.ok(Math.abs(+streams.find(s=>s.codec_name==="aac").duration-frames/30)<1/30);
      audio.push(generate(["-i",file,"-map","0:a","-f","hash","-hash","sha256","-"]).toString().trim());
      if (mode!=="zeroCopy") {
        const log = execFileSync(ffmpeg,["-v","error","-i",file,"-i",paths.zeroCopy,
          "-lavfi","ssim=stats_file=-","-f","null","-"],{encoding:"utf8"});
        const scores = [...log.matchAll(/All:([.0-9]+)/g)].map(m=>Number(m[1]));
        assert.equal(scores.length,frames);
        ssim[mode] = scores.reduce((a,b)=>a+b,0)/frames;
        console.error(input.codec_name, mode, "mean SSIM", ssim[mode], "minimum", Math.min(...scores));
        // The synthetic control compares identical hardware decoders. Real
        // footage compares FFmpeg and VideoToolbox color conversions.
        if (!path) assert.ok(ssim[mode]>.99);
        assert.ok(scores.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
      }
    }
    assert.equal(new Set(audio).size,1);
    const madSeconds=Object.fromEntries(modes.map(mode=>{
      const center=median(seconds[mode]);
      return [mode,median(seconds[mode].map(s=>Math.abs(s-center)))];
    }));
    const pairedStats={};
    if(paired || pairedMetal) {
      const [before,after]=modes;
      const digest = file=>generate(["-i",file,"-map","0:v:0","-pix_fmt","yuv420p","-f","hash","-hash","sha256","-"]).toString().trim();
      const reference=digest(paths[before]),candidate=digest(paths[after]);
      assert.match(reference,/^SHA256=[0-9a-f]{64}$/);
      assert.match(candidate,/^SHA256=[0-9a-f]{64}$/);
      pairedStats[pairedMetal?"pairedMetal":"pairedAsync"]={reference,candidate,decodedMatch:reference===candidate,
        changePercent:100*(median(seconds[after])/median(seconds[before])-1)};
    }
    reports.push({...pairedStats,input,outputCodec,width,height,frames,seconds,fixtureSha256,binaryHashes,helperHashes,cpu:cpus()[0].model,
      crop,loopFrames,isolated,excluded,warmups,samples,madSeconds,medianSeconds:Object.fromEntries(modes.map(m=>[m,median(seconds[m])])),
      meanFrameSSIM:ssim,decodedAudioMatches:true});
  }
  console.log(JSON.stringify(reports,null,2));
} finally {
  await rm(dir,{recursive:true,force:true});
}
