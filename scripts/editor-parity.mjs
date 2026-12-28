import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

// Compare the one-second synthetic trim on a common decoder. Frame hashes
// within a host stay strict. Across platforms encoders and font stacks differ.
export function comparePackedCuts(reference,candidate) {
  function ff(...args) {
    return execFileSync("ffmpeg",["-nostdin","-v","error","-xerror",...args],
      {timeout:30000,maxBuffer:4*1024*1024});
  }
  function decode(file) {
    const metadata = JSON.parse(execFileSync("ffprobe",["-v","error","-show_entries",
      "stream=codec_type,width,height,r_frame_rate,start_time","-of","json",file],{timeout:10000}));
    const video = metadata.streams.find(s=>s.codec_type==="video");
    assert.deepEqual([video.width,video.height,video.r_frame_rate],[320,180,"30/1"]);
    for (const stream of metadata.streams) assert.equal(Number(stream.start_time),0);
    const pcm = ff("-i",file,"-map","0:a:0","-ac","1","-ar","48000","-f","s16le","-");
    assert.ok(pcm.length>=96000 && pcm.length<=2*(48000+1024));
    const pixels = ff("-i",file,"-map","0:v:0","-pix_fmt","gray","-fps_mode","passthrough","-f","rawvideo","-");
    assert.equal(pixels.length,320*180*30);
    return {pcm,pixels};
  }
  const a=decode(reference), b=decode(candidate);
  const frames=[];
  let signal=0, noise=0;
  for (let frame=0;frame<30;frame++) {
    let sum=0;
    for (let i=frame*57600;i<(frame+1)*57600;i++) sum+=Math.abs(a.pixels[i]-b.pixels[i]);
    frames.push(sum/57600);
  }
  for (let offset=0;offset<96000;offset+=2) {
    const x=a.pcm.readInt16LE(offset), y=b.pcm.readInt16LE(offset);
    signal+=x*x;
    noise+=(x-y)**2;
  }
  assert.ok(signal>0,"Expected a non-silent reference");
  const report={frames:frames.length,worstFrameMeanLumaError:Math.max(...frames),
    samples:48000,relativeAudioRmsError:Math.sqrt(noise/signal)};
  assert.ok(report.worstFrameMeanLumaError<=5 && report.relativeAudioRmsError<=0.1,JSON.stringify(report));
  return report;
}

// The packed fixture's word spans [0.3, 0.8) seconds of the source. A trim
// starting at 0.2s moves the highlighted glyphs to frames 3 through 17.
// A whole-picture mean can miss a completely absent caption at this size.
export function checkPackedCaption(direct, captioned) {
  function decode(path, args) {
    return execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-xerror", "-i", path, ...args, "-"],
      {timeout:30000,maxBuffer:4*1024*1024});
  }
  const video = ["-map","0:v:0","-vf","crop=120:48:100:132","-pix_fmt","gray","-fps_mode","passthrough","-f","rawvideo"];
  const a = decode(direct,video), b = decode(captioned,video);
  const size = 120*48;
  assert.equal(a.length,30*size);
  assert.equal(b.length,a.length);
  const active = [], inactive = [];
  for (let frame=0; frame<30; frame++) {
    let count = 0;
    for (let i=frame*size; i<(frame+1)*size; i++)
      if (Math.abs(a[i]-b[i])>60) count++;
    const expected = frame >= 3 && frame < 18;
    assert.ok(expected ? count >= 30 : count <= 5, "Unexpected caption difference at frame "+frame+": "+count);
    (expected ? active : inactive).push(count);
  }
  const audio = ["-map","0:a:0","-ac","2","-ar","48000","-f","s16le"];
  const original = decode(direct,audio);
  assert.ok(original.length >= 48000*4);
  assert.ok(original.equals(decode(captioned,audio)), "Caption edit changed decoded audio");
  return {firstFrame:3,lastFrame:17,minActivePixels:Math.min(...active),maxInactivePixels:Math.max(...inactive),
    matchingStereoSamples:original.length/4};
}
