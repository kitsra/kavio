import test from "node:test";
import assert from "node:assert/strict";
import {observePackets,requireRepeatable} from "./encoder-observation.mjs";

test("rolling comparison finds changed payloads and refuses misaligned samples",()=>{
  const a=[{pts_time:"0",dts_time:"0",data_hash:"SHA256:"+"a".repeat(64)}];
  const b=[{...a[0],data_hash:"SHA256:"+"b".repeat(64)}];
  assert.equal(observePackets(a,b,1).packetComparison.changed,1);
  assert.notEqual(observePackets(a,a,1).packetSha256,observePackets(a,b,1).packetSha256);
  assert.throws(()=>observePackets(a,b,2),/packet per frame/);
  assert.throws(()=>observePackets(a,[{...a[0],pts_time:"1"}],1),/timing/);
});

test("strict repeatability includes warmup and requires every observation",()=>{
  const h="a".repeat(64);
  const rows=[0,1,2,3].map(round=>({round,warmup:round===0,nativeRgbSha256:h,
    yuvFrameHashesSha256:h,packetSha256:h,decodedHash:"SHA256="+h}));
  requireRepeatable(rows);
  for(const field of ["nativeRgbSha256","yuvFrameHashesSha256","packetSha256","decodedHash"]) {
    const copy=structuredClone(rows);
    copy[0][field]=copy[0][field].replace(/a/g,"b");
    assert.throws(()=>requireRepeatable(copy),/Different/);
    delete copy[0][field];
    assert.throws(()=>requireRepeatable(copy));
  }
  assert.throws(()=>requireRepeatable(rows.slice(1)));
});

test("AVC picture diagnostics distinguish metadata from picture changes", async t => {
  const {execFileSync}=await import("node:child_process");
  const {mkdtemp,rm}=await import("node:fs/promises");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const {avcPictureDigest}=await import("./encoder-observation.mjs");
  const {videoPackets}=await import("./packet-comparison.mjs");
  const dir=await mkdtemp(join(tmpdir(),"kavio-avc-observation-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const movie=join(dir,"input.mp4"), edited=join(dir,"supplemental.mp4");
  const ffmpeg=(...args)=>execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-nostdin","-v","error",...args]);
  ffmpeg("-f","lavfi","-i","testsrc2=s=96x64:r=10:d=1","-c:v","libx264",movie);
  ffmpeg("-i",movie,"-c:v","copy","-bsf:v","h264_metadata=sei_user_data=0123456789abcdef0123456789abcdef+test",edited);
  assert.notEqual(videoPackets(movie)[0].data_hash,videoPackets(edited)[0].data_hash);
  assert.equal(avcPictureDigest(movie),avcPictureDigest(edited));
});
