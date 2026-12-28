import assert from "node:assert/strict";
import {execFileSync, spawnSync} from "node:child_process";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {renderComposition} from "../dist/index.js";

const enabled=process.platform==="darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E==="1";
const binary=process.env.KAVIO_NATIVE_BINARY
  ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
const ff=(...args)=>execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",["-v","error",...args],{maxBuffer:16*1024*1024});
const stream=path=>JSON.parse(execFileSync(process.env.KAVIO_FFPROBE_PATH ?? "ffprobe",[
  "-v","error","-select_streams","v:0","-show_entries","stream=codec_name,profile,pix_fmt,has_b_frames,nb_frames",
  "-of","json",path
])).streams[0];
const luma=path=>ff("-i",path,"-vf","scale=1:1","-pix_fmt","gray","-f","rawvideo","-");

function documentFor(source,frames=30) {
  return {
    version:"0.1",
    composition:{width:160,height:90,fps:30,durationFrames:frames,background:"#000"},
    assets:{clip:{type:"video",src:source}},
    layers:[{id:"clip",type:"video",asset:"clip",fit:"fill",startFrame:0,durationFrames:frames,
      position:{x:80,y:45},anchor:"center",size:{width:160,height:90}}],
    audio:[],
    exports:[{name:"clip",format:"mp4",codec:"h264",width:160,height:90,fps:30}]
  };
}

test("standalone VideoToolbox presents HEVC Main B-frames through the final GOP",{skip:!enabled},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-vt-presentation-"));
  const oldAsync=process.env.KAVIO_VT_ASYNC;
  const oldBudget=process.env.KAVIO_VT_REORDER_BYTES;
  t.after(async()=>{
    if(oldAsync===undefined) delete process.env.KAVIO_VT_ASYNC;
    else process.env.KAVIO_VT_ASYNC=oldAsync;
    if(oldBudget===undefined) delete process.env.KAVIO_VT_REORDER_BYTES;
    else process.env.KAVIO_VT_REORDER_BYTES=oldBudget;
    await rm(dir,{recursive:true,force:true});
  });
  const source=join(dir,"main-bframes.mp4");
  // Each source frame has a unique luma. A final short GOP catches delayed
  // presentation frames which are otherwise easy to lose at EOF.
  ff("-f","lavfi","-i","nullsrc=s=160x90:r=30,geq=lum='30+5*N':cb=128:cr=128",
    "-frames:v","30","-vf","setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709",
    "-color_primaries","bt709","-color_trc","bt709","-colorspace","bt709",
    "-c:v","libx265","-tag:v","hvc1","-pix_fmt","yuv420p","-bf","4",
    "-x265-params","pools=1:frame-threads=1:bframes=4:b-adapt=0:keyint=12:min-keyint=12:scenecut=0:log-level=error",source);
  const sourceInfo=stream(source);
  assert.equal(sourceInfo.codec_name,"hevc");
  assert.equal(sourceInfo.profile,"Main");
  assert.equal(sourceInfo.pix_fmt,"yuv420p");
  assert.ok(sourceInfo.has_b_frames>0,"fixture must contain HEVC B-frames");
  const reference=luma(source);
  assert.equal(reference.length,30);
  const doc=documentFor(source);
  for(const [name,asyncMode] of [["sync",false],["async",true]]) {
    process.env.KAVIO_VT_ASYNC=asyncMode?"1":"0";
    delete process.env.KAVIO_VT_REORDER_BYTES;
    const rendered=await renderComposition(doc,{preset:"clip",renderMode:"native",nativeBinary:binary,
      decoder:"videotoolbox",compositor:"cpu",outDir:dir,outputName:`${name}.mp4`});
    assert.ok(rendered.ok,`${name}: ${JSON.stringify(rendered.errors)}`);
    assert.equal(rendered.native.videoDecoder,"videotoolbox");
    assert.equal(rendered.native.compositor,"cpu");
    assert.equal(rendered.native.zeroCopyVideo,undefined);
    assert.equal(rendered.native.fallbackReason,undefined);
    const output=luma(rendered.outputPath);
    assert.equal(output.length,30,`${name}: output must drain the final GOP`);
    for(let frame=0;frame<30;frame++)
      assert.ok(Math.abs(output[frame]-reference[frame])<=6,
        `${name}: frame ${frame} presentation mismatch, expected ${reference[frame]}, got ${output[frame]}`);
  }

  const h264=join(dir,"h264-bframes.mp4");
  ff("-f","lavfi","-i","nullsrc=s=160x90:r=30,geq=lum='40+7*N':cb=128:cr=128",
    "-frames:v","12","-c:v","libx264","-pix_fmt","yuv420p","-bf","3",
    "-x264-params","bframes=3:b-adapt=0:keyint=12:min-keyint=12:scenecut=0",h264);
  assert.ok(stream(h264).has_b_frames>0,"H.264 fixture must need presentation reordering");
  // The native renderer derives a reservation per layer, so exercise its
  // synchronous helper directly with the deliberate zero-byte reservation.
  const overBudget=spawnSync(join(dirname(binary),"kavio-vt-decode"),[
    "--input",h264,"--width","160","--height","90","--fps","30"
  ],{env:{...process.env,KAVIO_VT_ASYNC:"0",KAVIO_VT_REORDER_BYTES:"0"},timeout:30000,maxBuffer:160*90*4*2});
  assert.notEqual(overBudget.status,0,"a zero-byte reorder budget must fail closed instead of dropping B-frames");
  assert.equal(overBudget.stdout.length,160*90*4,"sync depth one may emit its first decoded surface, but no reordered frame");
  assert.match(overBudget.stderr.toString(),/VideoToolbox reorder window exceeds reserved surfaces/);
});
