import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import assert from "node:assert/strict";

export async function fileSha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// Normalize local paths but never conflate two media files of the same size.
export async function fixtureDigest(doc) {
  const cache = new Map(), assets = {};
  for (const [id,asset] of Object.entries(doc.assets)) {
    if (!cache.has(asset.src)) cache.set(asset.src,await fileSha256(asset.src));
    assets[id] = {...asset,src:cache.get(asset.src)};
  }
  return createHash("sha256").update(JSON.stringify({...doc,assets})).digest("hex");
}

export function mediaRegression(baseline, candidate) {
  for (const name of ["fixtureSha256","cpu","ffmpeg","height","fps","seconds","encoder","decoder",
      "sampleResources","sampleGpu","isolated"]) {
    assert.ok(candidate.summary[name] !== undefined, "Missing comparison field "+name);
    assert.equal(baseline.summary[name],candidate.summary[name],"Incompatible media benchmark field "+name);
  }
  assert.equal(baseline.summary.loopFrames??0,candidate.summary.loopFrames??0,"Incompatible video loop interval");
  assert.equal(!!baseline.summary.bframes,!!candidate.summary.bframes,"Incompatible B-frame fixture");
  assert.equal(!!baseline.summary.reverse,!!candidate.summary.reverse,"Incompatible playback direction");
  assert.equal(baseline.summary.decoderHelper,candidate.summary.decoderHelper,"Incompatible decoder helper profile");
  assert.equal(!!baseline.summary.hashNative,!!candidate.summary.hashNative,"Incompatible native hashing mode");
  assert.equal(!!baseline.summary.hashYuv,!!candidate.summary.hashYuv,"Incompatible YUV observation mode");
  assert.match(candidate.summary.fixtureSha256,/^[a-f0-9]{64}$/);
  const median = list=>[...list].sort((a,b)=>a-b)[Math.floor(list.length/2)];
  const describe = ({summary,rows})=>{
    assert.ok(!summary.profiles,"Compare one decoder profile at a time.");
    assert.ok(rows.some(row=>row.warmup===true),"Missing warmup");
    const measured = rows.filter(row=>row.warmup===false);
    assert.ok(measured.length>=3 && measured.length%2===1,"Require at least three measured samples and an odd sample count");
    for (const row of rows) {
      assert.equal(row.decodedFrames,summary.seconds*summary.fps);
      assert.equal(row.native.videoDecoder,summary.decoder);
      assert.equal(row.native.compositor,"cpu");
      if (summary.hashNative) {
        assert.match(row.nativeRgbSha256, /^[a-f0-9]{64}$/, "Missing native RGB digest");
        assert.equal(row.nativeRgbBytes, summary.height * 16 / 9 * summary.height * 3 * row.decodedFrames,
          "Incomplete native RGB stream");
      }
      if (summary.hashYuv) {
        assert.ok(summary.hashNative,"YUV comparison needs the native RGB observation");
        assert.equal(row.yuvFrames,row.decodedFrames);
        assert.match(row.yuvFrameHashesSha256,/^[a-f0-9]{64}$/);
      }
      assert.ok(Number.isFinite(row.wall) && row.wall>0);
      assert.ok(Math.abs(row.startDeltaMs)<=1000/summary.fps && Math.abs(row.durationDriftMs)<=1000/summary.fps);
    }
    const seconds = median(measured.map(row=>row.wall));
    return {samples:measured.length,medianSeconds:seconds,madSeconds:median(measured.map(row=>Math.abs(row.wall-seconds))),
      distinctHashes:new Set(measured.map(row=>row.decodedHash)).size};
  };
  const previous = describe(baseline), current = describe(candidate);
  // Decode comparisons include warmup. A cold-start picture discrepancy is
  // a fidelity result even when the timed samples all agree.
  const combined = [...baseline.rows,...candidate.rows];
  const decodedMatch = new Set(combined.map(row=>row.decodedHash)).size === 1;
  const nativeMatch = candidate.summary.hashNative
    ? new Set(combined.map(row=>row.nativeRgbSha256)).size === 1 : null;
  const yuvMatch = candidate.summary.hashYuv
    ? new Set(combined.map(row=>row.yuvFrameHashesSha256)).size===1 : null;
  const fidelity = {decodedMatch,nativeMatch,...(yuvMatch!==null && {yuvMatch}),
    review:!decodedMatch || nativeMatch===false || yuvMatch===false,
    firstDifference:nativeMatch===false ? "native-rgb" :
      yuvMatch===false ? "planar-yuv" : decodedMatch ? null : yuvMatch===true ? "downstream-of-planar-yuv" : nativeMatch===true ? "downstream-of-native-rgb" : "unresolved"};
  return {previous,current,fidelity,regressionPercent:100*(current.medianSeconds/previous.medianSeconds-1),
    investigate:current.medianSeconds>previous.medianSeconds*1.05};
}

// Observe precisely the bytes passed to the existing encoder in the same run.
// Yield each original buffer to preserve pipeline backpressure.
export function hashEncoderInput(runner, expectedBytes) {
  const hash=createHash("sha256");
  let bytes=0, complete=false, started=false;
  async function* observe(source) {
    for await (const chunk of source) {
      hash.update(chunk);
      bytes+=chunk.byteLength;
      yield chunk;
    }
    complete=true;
  }
  return {
    runner:{run(args, options={}) {
      assert.ok(options.stdin && !started,"Expected a single native RGB stream");
      started=true;
      return runner.run(args,{...options,stdin:observe(options.stdin)});
    }},
    finish() {
      assert.ok(complete,"Encoder did not consume the full native input");
      assert.equal(bytes,expectedBytes);
      return {nativeRgbBytes:bytes,nativeRgbSha256:hash.digest("hex")};
    }
  };
}

// Observe the exact planar filter output feeding the encoder. Keep the
// original mapping and output options intact. The second rawvideo stream
// records frame hashes only and is deliberately excluded from normal runs.
export function observeYuv(runner, path) {
  return {run(args, options) {
    const index = args.indexOf("-filter_complex") + 1;
    const target = "format=yuv420p[video_out]";
    assert.ok(index > 0 && args[index].split(target).length === 2 && args.includes("[video_out]"),
      "YUV observation requires one native planar video output");
    const observed = args.slice();
    observed[index] = args[index].replace(target,"format=yuv420p,split=2[video_out][kavio_yuv]");
    return runner.run([...observed,"-map","[kavio_yuv]","-an","-c:v","rawvideo","-pix_fmt","yuv420p",
      "-threads:v","1","-fps_mode","passthrough","-f","framehash","-hash","sha256",path],options);
  }};
}

export function yuvDigest(raw,width,height,frames,fps,reference) {
  const digest = createHash("sha256");
  let count=0, changed=0, first=null, last=null;
  assert.ok(Number.isSafeInteger(frames) && frames>0 && frames<=108000,"Unexpected YUV frame count");
  if (reference) assert.equal(reference.length,32*frames,"Wrong reference length");
  const frameHashes=Buffer.alloc(32*frames);
  const lines=raw.split(/\r?\n/);
  assert.ok(lines.includes("#dimensions 0: "+width+"x"+height),"Unexpected YUV dimensions");
  assert.ok(lines.includes("#hash: SHA256") && lines.includes("#codec_id 0: rawvideo"),"Unexpected YUV hash encoding");
  assert.ok(lines.includes("#tb 0: 1/"+fps),"Unexpected YUV clock");
  for(const line of lines) {
    if(!line.trim() || line.startsWith("#")) continue;
    const fields=line.split(",").map(value=>value.trim());
    assert.equal(fields.length,6,"Invalid YUV frame record");
    const [stream,dts,pts,duration,size,hash]=fields;
    assert.deepEqual([stream,dts,pts,duration,size],["0",String(count),String(count),"1",String(width*height*3/2)],
      "Unexpected YUV frame clock or size at "+count);
    assert.match(hash,/^[0-9a-f]{64}$/);
    const bytes=Buffer.from(hash,"hex");
    digest.update(bytes);
    bytes.copy(frameHashes,32*count);
    if (reference && !reference.subarray(count*32,count*32+32).equals(bytes)) {
      changed++;
      first ??= count;
      last=count;
    }
    count++;
  }
  assert.equal(count,frames,"Incomplete YUV frame stream");
  return {frameHashes,yuvFrames:count,yuvFrameHashesSha256:digest.digest("hex"),
    ...(reference && {yuvVsWarmup:{changed,first,last}})};

}
