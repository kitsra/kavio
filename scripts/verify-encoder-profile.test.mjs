import test from "node:test";
import assert from "node:assert/strict";
import {checkEncoderProfile} from "./verify-encoder-profile.mjs";

const hash="a".repeat(64);
const expected={encoder:"software",fixtureSha256:hash,nativeBinarySha256:hash};
const sample=()=>({
  nativeBinarySha256:hash,
  summary:{encoder:"software",fixtureSha256:hash,decoder:"software-prefetch",height:720,
    fps:24,seconds:1800,hashNative:true,hashYuv:true,verifyRepeatability:true,
    pip:true,isolated:true,synthetic:true},
  rows:[0,1,2,3].map(round=>({round,warmup:round===0,nativeRgbSha256:hash,
    yuvFrameHashesSha256:hash,packetSha256:hash,decodedHash:"SHA256="+hash,
    native:{compositor:"cpu",videoDecoder:"software-prefetch"},nativeRgbBytes:119439360000,
    decodedFrames:43200,yuvFrames:43200,packetComparison:{packets:43200,changed:0},
    startDeltaMs:0,durationDriftMs:0,avcPictureSha256:hash}))
});

test("accepts a pinned, complete four-export profile",()=>{
  assert.equal(checkEncoderProfile(sample(),expected).exports,4);
});
test("rejects stale builds, wrong encoder, short runs, partial playback and A/V drift",()=>{
  for (const change of [
    p=>p.nativeBinarySha256="b".repeat(64),p=>p.summary.encoder="videotoolbox",
    p=>p.summary.seconds=240,p=>p.summary.isolated=false,p=>p.rows[2].decodedFrames--,
    p=>p.rows[1].durationDriftMs++,p=>p.rows[0].packetComparison.changed++,
    p=>p.rows[3].avcPictureSha256="b".repeat(64),p=>p.rows[3].decodedHash="SHA256="+"c".repeat(64)
  ]) {
    const report=sample();
    change(report);
    assert.throws(()=>checkEncoderProfile(report,expected));
  }
});

test("short runs must match the explicitly chosen duration",()=>{
  const short=sample();
  short.summary.seconds=10;
  for (const row of short.rows) {
    row.decodedFrames=row.yuvFrames=row.packetComparison.packets=240;
    row.nativeRgbBytes=240*1280*720*3;
  }
  assert.equal(checkEncoderProfile(short,{...expected,seconds:10}).framesPerExport,240);
  assert.throws(()=>checkEncoderProfile(short,expected),/seconds/);
  assert.throws(()=>checkEncoderProfile(short,{...expected,seconds:301}),/duration/);
});
