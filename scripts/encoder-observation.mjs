// Collect compressed video evidence before the benchmark reuses video.mp4.
// Packet timing and payloads are independent of MP4 metadata and audio.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {comparePackets} from "./packet-comparison.mjs";

export function observePackets(reference, current, frameCount) {
  assert.equal(current.length, frameCount, "Expected one video packet per frame");
  const digest = createHash("sha256");
  for (const {pts_time,dts_time,data_hash} of current) {
    digest.update(JSON.stringify([pts_time,dts_time,data_hash])+"\n");
  }
  return {packetSha256:digest.digest("hex"), packetComparison:comparePackets(reference,current)};
}

export function requireRepeatable(rows) {
  assert.deepEqual(rows.map(row=>row.round),[0,1,2,3]);
  assert.deepEqual(rows.map(row=>row.warmup),[true,false,false,false]);
  for (const field of ["nativeRgbSha256","yuvFrameHashesSha256","packetSha256","decodedHash"]) {
    for (const row of rows)
      assert.match(row[field]??"",field==="decodedHash" ? /^SHA256=[a-f0-9]{64}$/ : /^[a-f0-9]{64}$/);
    assert.equal(new Set(rows.map(row=>row[field])).size,1,"Different "+field+" across exports");
  }
}

// Diagnostic only for the benchmark's AVC exports. Preserve all original
// packets for strict comparison. Never strip SEI from an exported file.
export function avcPictureDigest(file, ffmpeg=process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg") {
  const result=execFileSync(ffmpeg,["-nostdin","-v","error","-xerror","-i",file,
    "-map","0:v:0","-c:v","copy","-bsf:v","filter_units=pass_types=1-5",
    "-f","hash","-hash","sha256","-"],{encoding:"utf8"}).trim();
  assert.match(result,/^SHA256=[a-f0-9]{64}$/);
  const digest=result.slice(7);
  assert.notEqual(digest,createHash("sha256").digest("hex"),"No AVC picture data");
  return digest;
}
