import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";

// One complete decode for both measurements. Pass through every original PTS
// so FFmpeg cannot hide missing frames by duplicating a neighbouring picture.
export function decodedVideoStats(file, ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg") {
  const output = execFileSync(ffmpeg, [
    "-nostdin","-v","error","-xerror","-nostats","-progress","pipe:1",
    "-i",file,"-map","0:v:0","-fps_mode","passthrough","-f","hash","pipe:1"
  ], {encoding:"utf8",maxBuffer:8*1024*1024});
  const fields = new Map(output.trim().split(/\r?\n/).map(line=>line.split("=")));
  assert.equal(fields.get("progress"), "end", "Incomplete video decode");
  const decodedFrames = Number(fields.get("frame"));
  assert.ok(Number.isSafeInteger(decodedFrames) && decodedFrames > 0, "Missing decoded frames");
  const decodedHash = "SHA256=" + fields.get("SHA256");
  assert.match(decodedHash,/^SHA256=[a-f0-9]{64}$/);
  return {decodedFrames,decodedHash};
}
