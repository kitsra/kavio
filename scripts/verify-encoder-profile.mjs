// Check one pinned RC fixture. Short and long runs have distinct acceptance criteria.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {requireRepeatable} from "./encoder-observation.mjs";

export function checkEncoderProfile(report, {nativeBinarySha256,fixtureSha256,encoder,seconds=1800}) {
  const {summary,rows}=report;
  for (const digest of [nativeBinarySha256,fixtureSha256])
    assert.match(digest??"",/^[a-f0-9]{64}$/);
  assert.equal(report.nativeBinarySha256,nativeBinarySha256,"Unexpected renderer");
  assert.ok(Number.isInteger(seconds) && seconds>0 && (seconds<=300 || seconds===1800),"Invalid fixture duration");
  assert.ok(["software","videotoolbox"].includes(encoder),"Select a single encoder");
  for (const [field,value] of Object.entries({
    fixtureSha256,encoder,decoder:"software-prefetch",height:720,fps:24,seconds,
    hashNative:true,hashYuv:true,verifyRepeatability:true,pip:true,isolated:true,synthetic:true
  })) assert.equal(summary[field],value,"Unexpected "+field);
  const frames=24*seconds;
  requireRepeatable(rows);
  for (const row of rows) {
    assert.equal(row.native.compositor,"cpu");
    assert.equal(row.native.videoDecoder,summary.decoder);
    assert.equal(row.nativeRgbBytes,1280*720*3*frames);
    assert.equal(row.decodedFrames,frames);
    assert.equal(row.yuvFrames,frames);
    assert.equal(row.packetComparison.packets,frames);
    assert.equal(row.packetComparison.changed,0);
    assert.equal(row.startDeltaMs,0);
    assert.equal(row.durationDriftMs,0);
    assert.match(row.avcPictureSha256??"",/^[a-f0-9]{64}$/);
    assert.equal(row.avcPictureSha256,rows[0].avcPictureSha256);
  }
  return {encoder,nativeBinarySha256,fixtureSha256,seconds,framesPerExport:frames,exports:rows.length,
    decodedHash:rows[0].decodedHash,packetSha256:rows[0].packetSha256};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [file,encoder,nativeBinarySha256,fixtureSha256,duration]=process.argv.slice(2);
  assert.ok(file && fixtureSha256,"Expected results.json ENCODER RENDERER_SHA256 FIXTURE_SHA256 [SECONDS]");
  console.log(JSON.stringify(checkEncoderProfile(JSON.parse(await readFile(file,"utf8")),
    {encoder,nativeBinarySha256,fixtureSha256,seconds:duration===undefined ? 1800 : Number(duration)})));
}
