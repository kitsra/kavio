// Compare compressed video packet payloads in demux order, before decoding.
// Container metadata, audio and codec initialization data are excluded.
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";

export function videoPackets(file, ffprobe=process.env.KAVIO_FFPROBE_PATH ?? "ffprobe") {
  const json=execFileSync(ffprobe,["-v","error","-select_streams","v:0","-show_packets",
    "-show_data_hash","sha256","-show_entries","packet=pts_time,dts_time,data_hash",
    "-of","json",file],{encoding:"utf8",maxBuffer:96*1024*1024});
  const {packets}=JSON.parse(json);
  assert.ok(Array.isArray(packets) && packets.length>0, "No video packets found");
  for (const packet of packets) {
    assert.ok(Number.isFinite(Number(packet.pts_time)) && Number.isFinite(Number(packet.dts_time)),
      "A packet has no presentation or decode timestamp");
    assert.match(packet.data_hash,/^SHA256:[0-9a-f]{64}$/i);
  }
  return packets;
}

export function comparePackets(a,b) {
  assert.ok(a.length && a.length===b.length,"Expected equal nonzero packet counts");
  let changed=0, first=null, earliestPtsSeconds=null;
  for (let index=0; index<a.length; index++) {
    const ref=a[index], test=b[index];
    assert.ok(ref.pts_time===test.pts_time && ref.dts_time===test.dts_time,
      "Packet timing diverged at demux index "+index);
    if (ref.data_hash===test.data_hash) continue;
    const ptsSeconds=Number(ref.pts_time);
    first ??= {index,ptsSeconds,dtsSeconds:Number(ref.dts_time)};
    earliestPtsSeconds=Math.min(earliestPtsSeconds??Infinity,ptsSeconds);
    changed++;
  }
  return {packets:a.length,changed,first,earliestPtsSeconds};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [a,b,report]=process.argv.slice(2);
  assert.ok(a && b && report,"Supply reference video, candidate video and new JSON report path.");
  const result=comparePackets(videoPackets(a),videoPackets(b));
  await writeFile(report,JSON.stringify(result,null,2)+"\n",{flag:"wx"});
  console.log(JSON.stringify(result));
}
