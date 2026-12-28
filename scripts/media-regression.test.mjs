import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fixtureDigest,mediaRegression} from "./media-regression.mjs";

test("media fixture identity follows content and timing across directory changes",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-fixture-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const digest=(file,duration=24)=>fixtureDigest({assets:{clip:{src:join(dir,file)}},duration});
  await writeFile(join(dir,"a"),"A");
  await writeFile(join(dir,"b"),"A");
  const expected=await digest("a");
  assert.equal(await digest("b"),expected);
  assert.notEqual(await digest("b",25),expected);
  await writeFile(join(dir,"b"),"B");
  assert.notEqual(await digest("b"),expected);
});

test("video regressions exclude warmup, preserve slow outliers and reject mismatched profiles",()=>{
  const report=wall=>({summary:{fixtureSha256:"b".repeat(64),cpu:"M1",ffmpeg:"8",height:720,fps:24,seconds:10,
    encoder:"software",decoder:"software",sampleResources:true,sampleGpu:false,isolated:true},
    rows:[1,wall-1,wall,99].map((wall,i)=>({wall,warmup:i===0,decodedFrames:240,startDeltaMs:0,durationDriftMs:0,
      native:{videoDecoder:"software",compositor:"cpu"},decodedHash:"hash"}))});
  const reference=report(20);
  assert.equal(mediaRegression(reference,report(21)).investigate,false);
  const result=mediaRegression(reference,report(22));
  assert.equal(result.investigate,true);
  assert.equal(result.current.madSeconds,1);
  const incompatible=report(19);
  incompatible.summary.sampleGpu=true;
  assert.throws(()=>mediaRegression(reference,incompatible),/sampleGpu/);
  const wrongDirection=report(19);
  wrongDirection.summary.reverse=true;
  assert.throws(()=>mediaRegression(reference,wrongDirection),/direction/);
  const wrongHelper=report(19);
  wrongHelper.summary.decoderHelper="kavio-vt-async";
  assert.throws(()=>mediaRegression(reference,wrongHelper),/helper profile/);
  const short=report(1);
  short.rows.pop();
  assert.throws(()=>mediaRegression(reference,short),/three measured/);
});

test("same-run encoder observer preserves input chunks and refuses incomplete streams",async()=>{
  const {hashEncoderInput}=await import("./media-regression.mjs");
  const {createHash}=await import("node:crypto");
  const chunks=[Buffer.from("one"),Buffer.from("two")];
  const received=[];
  const observed=hashEncoderInput({async run(args,{stdin,signal}){
    assert.equal(signal,"forwarded");
    for await(const chunk of stdin) received.push(chunk);
  }},6);
  assert.throws(()=>observed.finish(),/full native input/);
  await observed.runner.run([],{stdin:chunks,signal:"forwarded"});
  assert.equal(received[0],chunks[0]);
  assert.equal(received[1],chunks[1]);
  assert.deepEqual(observed.finish(),{nativeRgbBytes:6,nativeRgbSha256:createHash("sha256").update("onetwo").digest("hex")});
  const short=hashEncoderInput({async run(args,{stdin}){for await (const chunk of stdin) return chunk;}},6);
  await short.runner.run([],{stdin:chunks});
  assert.throws(()=>short.finish(),/full native input/);
});

test("fidelity checks distinguish native changes, downstream differences and unobserved inputs",()=>{
  const base={summary:{fixtureSha256:"f".repeat(64),cpu:"M1",ffmpeg:"8",height:720,fps:24,seconds:1,
    encoder:"videotoolbox",decoder:"software",sampleResources:false,sampleGpu:false,isolated:true,hashNative:true},
    rows:[0,1,2,3].map(round=>({wall:1,warmup:round===0,decodedFrames:24,startDeltaMs:0,durationDriftMs:0,
      native:{videoDecoder:"software",compositor:"cpu"},decodedHash:"SHA256="+"1".repeat(64),
      nativeRgbBytes:1280*720*3*24,nativeRgbSha256:"2".repeat(64)}))};
  const candidate=structuredClone(base);
  assert.equal(mediaRegression(base,candidate).fidelity.review,false);
  candidate.rows[0].decodedHash="SHA256="+"3".repeat(64);
  assert.deepEqual(mediaRegression(base,candidate).fidelity,{
    decodedMatch:false,nativeMatch:true,review:true,firstDifference:"downstream-of-native-rgb"});
  candidate.rows[3].nativeRgbSha256="4".repeat(64);
  assert.equal(mediaRegression(base,candidate).fidelity.firstDifference,"native-rgb");
  candidate.rows[3].nativeRgbBytes--;
  assert.throws(()=>mediaRegression(base,candidate),/Incomplete native RGB/);
  base.summary.hashNative=candidate.summary.hashNative=false;
  assert.equal(mediaRegression(base,candidate).fidelity.firstDifference,"unresolved");
});

test("YUV observation splits only the known planar output and checks every frame", async()=>{
  const {observeYuv,yuvDigest}=await import("./media-regression.mjs");
  const runner=observeYuv({run(args,opts){assert.equal(opts.signal,1); return args;}},"frame.sha256");
  const args=["-filter_complex","[0:v]format=yuv420p[video_out];[1:a]anull[audio]","-map","[video_out]","movie.mp4"];
  const observed=runner.run(args,{signal:1});
  assert.equal(args.length,5);
  assert.match(observed[1],/split=2\[video_out\]\[kavio_yuv\];\[1:a\]anull/);
  assert.equal(observed[4],"movie.mp4");
  assert.equal(observed.at(-1),"frame.sha256");
  assert.throws(()=>runner.run(["-map","[video_out]"]),/one native planar/);
  const raw="#hash: SHA256\n#dimensions 0: 2x2\n#codec_id 0: rawvideo\n#tb 0: 1/24\n0, 0, 0, 1, 6, "+"a".repeat(64)+"\n0,1,1,1,6,"+"b".repeat(64)+"\n";
  const check=text=>yuvDigest(text,2,2,2,24);
  assert.equal(check(raw).yuvFrames,2);
  assert.deepEqual(yuvDigest(raw.replace("bbbb","cccc"),2,2,2,24,check(raw).frameHashes).yuvVsWarmup,
    {changed:1,first:1,last:1});
  assert.throws(()=>check(raw.replace("2x2","4x1")),/dimensions/);
  assert.notEqual(check(raw).yuvFrameHashesSha256,check(raw.replace("aaaa","cccc")).yuvFrameHashesSha256);
  assert.throws(()=>check(raw.replace("1/24","1/25")),/clock/);
  assert.throws(()=>check(raw.replace("0,1,1","0,0,0")),/clock/);
  assert.throws(()=>check(raw.replace(", 6,",", 5,")),/size/);
  assert.throws(()=>check(raw.split("\n").slice(0,-2).join("\n")),/Incomplete/);
});

test("YUV regression reports distinguish conversion from downstream encoder variation",()=>{
  const base={summary:{fixtureSha256:"f".repeat(64),cpu:"M1",ffmpeg:"8",height:720,fps:24,seconds:1,
    encoder:"videotoolbox",decoder:"software",sampleResources:false,sampleGpu:false,isolated:true,hashNative:true,hashYuv:true},
    rows:[0,1,2,3].map(round=>({wall:1,warmup:round===0,decodedFrames:24,startDeltaMs:0,durationDriftMs:0,
      native:{videoDecoder:"software",compositor:"cpu"},decodedHash:"SHA256="+"1".repeat(64),
      nativeRgbBytes:1280*720*3*24,nativeRgbSha256:"2".repeat(64),yuvFrames:24,yuvFrameHashesSha256:"3".repeat(64)}))};
  const next=structuredClone(base);
  next.rows[0].decodedHash="SHA256="+"4".repeat(64);
  assert.equal(mediaRegression(base,next).fidelity.firstDifference,"downstream-of-planar-yuv");
  next.rows[1].yuvFrameHashesSha256="5".repeat(64);
  assert.equal(mediaRegression(base,next).fidelity.firstDifference,"planar-yuv");
  next.summary.hashYuv=false;
  assert.throws(()=>mediaRegression(base,next),/Incompatible YUV/);
});

import {compareVideoTransports} from "./compare-video-transports.mjs";

test("transport comparison uses measured clocks and rejects incompatible or incomplete reports",()=>{
  const make=()=>[{
    cpu:"M1",input:{codec_name:"h264"},width:1080,height:1080,frames:90,outputCodec:"h264",
    crop:true,isolated:true,fixtureSha256:"a".repeat(64),decodedAudioMatches:true,
    binaryHashes:{syncRGBA:"b".repeat(64),zeroCopy:"b".repeat(64)},meanFrameSSIM:{syncRGBA:.998},
    samples:["syncRGBA","zeroCopy"].flatMap(mode=>[99,1,1,2].map((elapsed,i)=>({
      mode,pass:i-1,elapsed,startDeltaMs:0,durationDriftMs:0,decodedFrames:90
    })))
  }];
  const current=make();
  current[0].samples[5].elapsed=1.07;
  const [sync,shared]=compareVideoTransports(make(),current);
  assert.equal(sync.investigate,false);
  assert.equal(shared.investigate,true);
  assert.equal(shared.candidate.seconds.median,1.07);
  for (const change of [r=>r.fixtureSha256="f".repeat(64),r=>r.samples.shift(),
    r=>r.samples[1].decodedFrames--,r=>r.samples[2].durationDriftMs=40,
    r=>r.isolated=false,r=>r.samples[2].gpuMs=12,r=>r.samples[3].pass=1]) {
    const broken=make();
    change(broken[0]);
    assert.throws(()=>compareVideoTransports(make(),broken));
  }
});
