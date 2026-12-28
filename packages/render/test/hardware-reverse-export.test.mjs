import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {renderComposition} from "../dist/index.js";

const enabled=process.platform==="darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E==="1";
const native=process.env.KAVIO_NATIVE_BINARY
  ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
const ff=(...args)=>execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",["-v","error",...args],{maxBuffer:8*1024*1024});
const probe=path=>JSON.parse(execFileSync(process.env.KAVIO_FFPROBE_PATH ?? "ffprobe",[
  "-v","error","-select_streams","v:0","-show_frames","-show_entries","stream=codec_name,codec_tag_string,has_b_frames:frame=key_frame",
  "-of","json",path
]));

function reverseDocument(source) {
  return {
    version:"0.1",
    composition:{width:160,height:90,fps:30,durationFrames:12,background:"#000000"},
    assets:{source:{type:"video",src:source}},
    layers:[{
      id:"reverse",
      type:"video",
      asset:"source",
      reverse:true,
      startFrame:0,
      durationFrames:12,
      position:{x:80,y:45},
      size:{width:160,height:90},
      anchor:"center",
      fit:"fill"
    }],
    audio:[],
    exports:[{name:"reverse",format:"mp4",codec:"h264",width:160,height:90,fps:30}]
  };
}

test("VideoToolbox reverse export uses a standalone upload before the shared Metal encoder sink",{skip:!enabled},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-vt-reverse-"));
  const priorZeroCopy=process.env.KAVIO_ZERO_COPY;
  t.after(async()=>{
    if(priorZeroCopy===undefined) delete process.env.KAVIO_ZERO_COPY;
    else process.env.KAVIO_ZERO_COPY=priorZeroCopy;
    await rm(dir,{recursive:true,force:true});
  });
  const source=join(dir,"all-i-baseline.mp4");
  // Four unambiguous three-frame color runs. All-I H.264 makes reverse
  // sampling independent of decode-order reordering.
  ff(
    "-f","lavfi","-i","color=red:s=160x90:r=30:d=0.1",
    "-f","lavfi","-i","color=green:s=160x90:r=30:d=0.1",
    "-f","lavfi","-i","color=blue:s=160x90:r=30:d=0.1",
    "-f","lavfi","-i","color=yellow:s=160x90:r=30:d=0.1",
    "-filter_complex","[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0",
    "-frames:v","12","-c:v","libx264","-profile:v","baseline","-pix_fmt","yuv420p",
    "-g","1","-keyint_min","1","-bf","0","-x264-params","scenecut=0:open_gop=0",
    "-tag:v","avc1",source
  );
  const sourceInfo=probe(source);
  assert.equal(sourceInfo.streams[0].codec_name,"h264");
  assert.equal(sourceInfo.streams[0].has_b_frames,0);
  assert.ok(sourceInfo.frames.every(frame=>frame.key_frame===1),"fixture must be all-I H.264");

  const doc=reverseDocument(source);
  const render=outputName=>renderComposition(doc,{
    preset:"reverse",
    renderMode:"native",
    nativeBinary:native,
    decoder:"videotoolbox",
    compositor:"metal",
    encoder:"videotoolbox",
    outDir:dir,
    outputName
  });
  delete process.env.KAVIO_ZERO_COPY;
  const result=await render("reverse.mp4");
  assert.equal(result.ok,true,JSON.stringify(result.errors));
  assert.equal(result.native.videoDecoder,"videotoolbox");
  assert.equal(result.native.compositor,"metal");
  assert.equal(result.native.transfer,"shared-video","the hardware encoder must retain the shared-video sink");
  assert.equal(result.native.zeroCopyVideo,undefined,"reverse requires standalone VideoToolbox decode followed by an upload");
  const outputInfo=probe(result.outputPath);
  assert.equal(outputInfo.streams[0].codec_name,"h264","VideoToolbox encoded an H.264 MP4");
  assert.equal(outputInfo.streams[0].codec_tag_string,"avc1");
  const pixels=ff("-i",result.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-");
  assert.equal(pixels.length,12*160*90*3);
  const colors={red:[255,0,0],green:[0,128,0],blue:[0,0,255],yellow:[255,255,0]};
  const expected=["yellow","blue","green","red"];
  for(let frame=0;frame<12;frame++) {
    const actual=[...pixels.subarray((frame*160*90+(45*160)+80)*3,(frame*160*90+(45*160)+80)*3+3)];
    const want=colors[expected[Math.floor(frame/3)]];
    assert.ok(actual.every((value,index)=>Math.abs(value-want[index])<38),
      `reverse frame ${frame}: expected ${want}, got ${actual}`);
  }

  process.env.KAVIO_ZERO_COPY="1";
  const forced=await render("reverse-zero-copy.mp4");
  assert.equal(forced.ok,false,"an explicit zero-copy request must not silently downgrade for reverse playback");
  assert.match(JSON.stringify(forced.errors),/zero.?copy|reverse/i);
});
